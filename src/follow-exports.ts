import type {
  ExportKind,
  LocalExport,
  ModuleExports,
  ReExport,
} from "./module-exports";
import { SvelteAstError } from "./nodes";
import type { FollowExportsOptions } from "./options";
import { ParseError } from "./parse-error";
import { parseExports } from "./parse-exports";

/** A name a module exports, followed to the module that declares it. */
export interface FollowedExport {
  /** The exported name, as {@link LocalExport}'s. */
  name: string;
  /**
   * Its kind where it's declared, or `"type"` when a type-only export or
   * `export type *` is on the way to it. A name that couldn't be followed
   * is a value.
   */
  kind: ExportKind;
  /**
   * The file that declares it, or, for a namespace (`export * as a`), the
   * file it's the namespace of. `undefined` when its source couldn't be
   * resolved or read, or doesn't export it.
   */
  file: string | undefined;
}

/** An `export … from` source {@link followExports} couldn't follow. */
export interface MissingExportSource {
  /** The file whose `export … from` names it. */
  file: string;
  /** The module specifier, as written. */
  source: string;
}

/**
 * A name two `export *` give from different declarations, which
 * {@link followExports} leaves out of `exports`.
 */
export interface AmbiguousExport {
  /** The exported name. */
  name: string;
  /**
   * The files that declare it, in the order met. For one re-exported from
   * a source that couldn't be followed, the file that re-exports it.
   */
  files: string[];
}

/** A module's export table, its re-exports followed across files. */
export interface FollowExportsResult {
  /**
   * Every name the module exports: its own, as {@link parseExports} lists
   * them, then those from its `export *` statements, in their order.
   */
  exports: FollowedExport[];
  /**
   * The names left out of `exports` because two `export *` give them from
   * different declarations, as JavaScript leaves them out of the module's
   * namespace. TypeScript reports each as error 2308, at the second
   * `export *`, and keeps the first.
   */
  ambiguous: AmbiguousExport[];
  /**
   * The sources that couldn't be resolved or read, in the order they were
   * met. An `export *` from one contributes nothing.
   */
  missing: MissingExportSource[];
}

interface Module {
  file: string;
  table: ModuleExports;
  own: Map<string, LocalExport | ReExport>;
}

// invariant: one `id` is one declaration, or one file's namespace, so
// two `export *` that reach it by different paths don't make it ambiguous.
interface Binding {
  id: string;
  file: string | undefined;
  // The file an ambiguity reports: `file`, or the re-export's own.
  at: string;
  kind: ExportKind;
}

interface Ambiguity {
  bindings: Binding[];
}

type Resolution = Binding | Ambiguity | undefined;

interface Walk {
  options: FollowExportsOptions;
  cache: Map<string, ModuleExports | undefined>;
  modules: Map<string, Module | undefined>;
  targets: Map<string, string | undefined>;
  resolutions: Map<string, Resolution>;
  // The names being resolved, by their depth in the walk.
  resolving: Map<string, number>;
  // The lowest depth a resolution in progress met itself again at.
  cycleDepth: number;
  missing: MissingExportSource[];
  missed: Set<string>;
}

const DECLARATION_FILE = /\.d\.[cm]?ts$/;
const TYPESCRIPT_FILE = /\.(?:[cm]?ts|tsx)$/;

/**
 * Reads a module's full export table, following its re-exports across
 * files as JavaScript links them: the module's own names win over
 * `export *`, which never re-exports `default`, and a name two `export *`
 * give from different declarations is ambiguous: left out of `exports`, as
 * JavaScript leaves it out of the module's namespace, and listed in
 * `ambiguous`, as TypeScript reports it. A name re-exported from a module
 * `resolve` or `read` can't give is a value, as to TypeScript's checker,
 * and that source is listed in `missing`.
 *
 * Throws an `Error` naming the file on a syntax error in any module it
 * reads, with the {@link ParseError} as its `cause`, or when `read` can't
 * read `file`.
 *
 * @example
 * ```ts
 * import { followExports } from "svelte-ast";
 *
 * const files = new Map([
 *   ["/a.js", 'export * from "./b.js";\nexport const a = 1;'],
 *   ["/b.js", "export const a = 2, b = 3;\nexport default b;"],
 * ]);
 * const { exports, ambiguous, missing } = followExports("/a.js", {
 *   read: (file) => files.get(file),
 *   resolve: (specifier) => specifier.replace(".", ""),
 * });
 * exports;
 * // [{ name: "a", kind: "value", file: "/a.js" },
 * //  { name: "b", kind: "value", file: "/b.js" }]
 * ambiguous; // []
 * missing; // []
 * ```
 */
export function followExports(
  file: string,
  options: FollowExportsOptions,
): FollowExportsResult {
  const walk: Walk = {
    options,
    cache: options.cache ?? new Map<string, ModuleExports | undefined>(),
    modules: new Map(),
    targets: new Map(),
    resolutions: new Map(),
    resolving: new Map(),
    cycleDepth: Infinity,
    missing: [],
    missed: new Set(),
  };
  const root = moduleOf(walk, file);
  if (!root) {
    throw new SvelteAstError(
      "SA_FOLLOW_UNREADABLE",
      `svelte-ast: followExports: can't read ${file}`,
    );
  }
  const names = new Set<string>();
  addExportedNames(walk, root, names, new Set(), false);
  const exports: FollowedExport[] = [];
  const ambiguous: AmbiguousExport[] = [];
  for (const name of names) {
    const found = resolveExport(walk, root, name);
    if (found === undefined) continue;
    if ("bindings" in found) {
      const files = new Set(found.bindings.map((binding) => binding.at));
      ambiguous.push({ name, files: [...files] });
    } else {
      exports.push({ name, kind: found.kind, file: found.file });
    }
  }
  return { exports, ambiguous, missing: walk.missing };
}

// spec: ECMA-262's GetExportedNames: a module met again contributes
// nothing, so a cycle of `export *` ends.
function addExportedNames(
  walk: Walk,
  module: Module,
  names: Set<string>,
  visited: Set<string>,
  star: boolean,
): void {
  if (visited.has(module.file)) return;
  visited.add(module.file);
  for (const name of module.own.keys()) {
    if (!star || !isOwnOnly(name)) names.add(name);
  }
  for (const { source } of module.table.stars) {
    const target = followSource(walk, module, source);
    if (target) addExportedNames(walk, target, names, visited, true);
  }
}

// spec: ECMA-262's ResolveExport. A name met again while it's resolved is
// a cycle and resolves to nothing there; a result that depended on one is
// cached only by the resolution the cycle started from.
function resolveExport(walk: Walk, module: Module, name: string): Resolution {
  const key = `${module.file}\0${name}`;
  if (walk.resolutions.has(key)) return walk.resolutions.get(key);
  const seenAt = walk.resolving.get(key);
  if (seenAt !== undefined) {
    walk.cycleDepth = Math.min(walk.cycleDepth, seenAt);
    return undefined;
  }
  const depth = walk.resolving.size;
  const outer = walk.cycleDepth;
  walk.resolving.set(key, depth);
  walk.cycleDepth = Infinity;
  const found = resolveUncached(walk, module, name);
  walk.resolving.delete(key);
  const complete = walk.cycleDepth >= depth;
  if (complete) walk.resolutions.set(key, found);
  walk.cycleDepth = complete ? outer : Math.min(outer, walk.cycleDepth);
  return found;
}

function resolveUncached(walk: Walk, module: Module, name: string): Resolution {
  const own = module.own.get(name);
  if (own) return ownBinding(walk, module, own);
  if (isOwnOnly(name)) return undefined;
  // ResolveExport stops at the first clash; this goes on, so `ambiguous`
  // lists every declaration that clashes.
  const found: Binding[] = [];
  for (const star of module.table.stars) {
    const target = followSource(walk, module, star.source);
    if (!target) continue;
    const next = resolveExport(walk, target, name);
    if (!next) continue;
    for (const binding of "bindings" in next ? next.bindings : [next]) {
      const kind = star.typeOnly ? "type" : binding.kind;
      const index = found.findIndex(({ id }) => id === binding.id);
      if (index === -1) found.push(withKind(binding, kind));
      else if (kind === "value") found[index] = withKind(binding, kind);
    }
  }
  if (found.length > 1) return { bindings: found };
  return found[0];
}

// spec: TypeScript's checker resolves a re-export it can't follow, or a
// cycle of them, to its unknown symbol, which is a value.
function ownBinding(
  walk: Walk,
  module: Module,
  own: LocalExport | ReExport,
): Binding {
  if (!("source" in own)) {
    return {
      id: `${module.file}\0${own.name}`,
      file: module.file,
      at: module.file,
      kind: own.kind,
    };
  }
  const kind: ExportKind = own.typeOnly ? "type" : "value";
  const unknown: Binding = {
    id: `\0${module.file}\0${own.name}`,
    file: undefined,
    at: module.file,
    kind,
  };
  if (own.imported === "*") {
    const file = resolveSource(walk, module, own.source);
    return file === undefined
      ? unknown
      : { id: `${file}\0*`, file, at: file, kind };
  }
  const target = followSource(walk, module, own.source);
  const found = target && resolveExport(walk, target, own.imported);
  if (!found || "bindings" in found) return unknown;
  return own.typeOnly ? withKind(found, kind) : found;
}

function withKind(binding: Binding, kind: ExportKind): Binding {
  return binding.kind === kind ? binding : { ...binding, kind };
}

// spec: `export *` re-exports neither a default nor
// TypeScript's `export =`.
function isOwnOnly(name: string): boolean {
  return name === "default" || name === "export=";
}

function followSource(
  walk: Walk,
  module: Module,
  source: string,
): Module | undefined {
  const file = resolveSource(walk, module, source);
  if (file === undefined) return undefined;
  const target = moduleOf(walk, file);
  if (!target) addMissing(walk, module, source);
  return target;
}

function resolveSource(
  walk: Walk,
  module: Module,
  source: string,
): string | undefined {
  const key = `${module.file}\0${source}`;
  if (walk.targets.has(key)) return walk.targets.get(key);
  const file = walk.options.resolve(source, module.file);
  walk.targets.set(key, file);
  if (file === undefined) addMissing(walk, module, source);
  return file;
}

function addMissing(walk: Walk, module: Module, source: string): void {
  const key = `${module.file}\0${source}`;
  if (walk.missed.has(key)) return;
  walk.missed.add(key);
  walk.missing.push({ file: module.file, source });
}

function moduleOf(walk: Walk, file: string): Module | undefined {
  if (walk.modules.has(file)) return walk.modules.get(file);
  let table: ModuleExports | undefined;
  if (walk.cache.has(file)) {
    table = walk.cache.get(file);
  } else {
    table = readExports(walk.options, file);
    walk.cache.set(file, table);
  }
  const module = table && { file, table, own: ownExports(table) };
  walk.modules.set(file, module);
  return module;
}

function readExports(
  options: FollowExportsOptions,
  file: string,
): ModuleExports | undefined {
  const source = options.read(file);
  if (source === undefined) return undefined;
  const dts = options.dts ?? DECLARATION_FILE.test(file);
  const typescript = options.typescript ?? TYPESCRIPT_FILE.test(file);
  try {
    return parseExports(source, { typescript, dts });
  } catch (error) {
    if (!(error instanceof ParseError)) throw error;
    const at = error.start
      ? `:${error.start.line}:${error.start.column + 1}`
      : "";
    throw new SvelteAstError(
      "SA_FOLLOW_SYNTAX",
      `svelte-ast: followExports: ${file}${at}: ${error.reason}`,
      {
        cause: error,
      },
    );
  }
}

function ownExports(table: ModuleExports): Map<string, LocalExport | ReExport> {
  const own = new Map<string, LocalExport | ReExport>();
  for (const local of table.locals) own.set(local.name, local);
  for (const reExport of table.reExports) own.set(reExport.name, reExport);
  return own;
}
