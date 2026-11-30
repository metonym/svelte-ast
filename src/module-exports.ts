import { extractIdentifiers } from "./extract-identifiers";
import type { JsdocType } from "./jsdoc-types";
import type {
  ExportDefaultDeclaration,
  Expression,
  Identifier,
  ProgramBody,
  StringLiteral,
  Super,
} from "./types/estree";
import type {
  EntityName,
  TSImportEqualsDeclaration,
  TSModuleDeclaration,
} from "./types/typescript";

/** Whether an export has a value at run time, or is only a type. */
export type ExportKind = "value" | "type";

/** A name a module exports from its own declarations. */
export interface LocalExport {
  /**
   * The exported name: `"default"` for `export default`, and `"export="`,
   * TypeScript's name for it, for `export =`.
   */
  name: string;
  /**
   * `"value"` for a variable, function, class, enum (`const enum`
   * included) or a namespace that holds a value; `"type"` for an
   * interface, a type alias, a namespace of types only, and anything
   * exported with `export type` or `type` before its name.
   */
  kind: ExportKind;
}

/**
 * A name a module exports from another one: `export { a } from "b"`,
 * `export * as a from "b"`, or a binding it imports and exports again.
 */
export interface ReExport {
  /** The exported name, as {@link LocalExport}'s. */
  name: string;
  /** The module specifier, as written: `"./b.js"`. */
  source: string;
  /**
   * The name in `source`: `"default"` for its default export, `"*"` for
   * its namespace (`export * as a`, `import * as a`, `import a =
   * require("b")`).
   */
  imported: string;
  /**
   * Whether only its type is exported: `export type`, `import type`, or
   * `type` before the name. Otherwise its kind is the one `source` gives.
   */
  typeOnly: boolean;
}

/** An `export * from "b"`. */
export interface StarExport {
  /** The module specifier, as written. */
  source: string;
  /** Whether it's `export type * from "b"`. */
  typeOnly: boolean;
}

/** A module's export table, read from its source alone. */
export interface ModuleExports {
  /** The names its own declarations export, in source order. */
  locals: LocalExport[];
  /** The names it exports from other modules, in source order. */
  reExports: ReExport[];
  /** Its `export *` statements, in source order. */
  stars: StarExport[];
}

type Statement = ProgramBody;

type Binding =
  | { kind: "import"; source: string; imported: string; typeOnly: boolean }
  | { kind: "alias"; reference: EntityName; typeOnly: boolean };

interface Scope {
  statements: Statement[];
  parent: Scope | undefined;
  ambient: boolean;
  // Declarations without `export` are exported too, as in a `.d.ts`.
  exportContext: boolean;
  kinds: Map<string, ExportKind>;
  namespaces: Map<string, TSModuleDeclaration[]>;
  bindings: Map<string, Binding>;
}

// spec: TypeScript's ModuleInstanceState, in its order, since its binder
// compares the states as numbers.
const NON_INSTANTIATED = 0;
const INSTANTIATED = 1;
const CONST_ENUM_ONLY = 2;

export function exportsOf(
  body: Statement[],
  dts: boolean,
  jsdocTypes: JsdocType[],
): ModuleExports {
  const table: ModuleExports = { locals: [], reExports: [], stars: [] };
  // spec: a file without an import or an export is a script to TypeScript,
  // with no exports, whatever it declares.
  if (!body.some(isModuleIndicator)) return table;
  const scope = scopeOf(body, undefined, dts);
  const entries = new Map<string, LocalExport | ReExport>();
  const add = (name: string, entry: LocalExport | ReExport): void => {
    const seen = entries.get(name);
    if (seen) {
      // A JSDoc type merges with the value of the same name.
      if (!("source" in seen) && !("source" in entry)) {
        if (entry.kind === "value") seen.kind = "value";
      }
      return;
    }
    entries.set(name, entry);
    if ("source" in entry) table.reExports.push(entry);
    else table.locals.push(entry);
  };
  let next = 0;
  const addTypesBefore = (offset: number): void => {
    for (let type = jsdocTypes[next]; type && type.start < offset;) {
      add(type.name, { name: type.name, kind: "type" });
      type = jsdocTypes[++next];
    }
  };
  for (const statement of body) {
    addTypesBefore(statement.start);
    tableEntries(statement, scope, add, table.stars);
  }
  addTypesBefore(Infinity);
  return table;
}

function tableEntries(
  statement: Statement,
  scope: Scope,
  add: (name: string, entry: LocalExport | ReExport) => void,
  stars: StarExport[],
): void {
  if (statement.type === "ExportNamedDeclaration") {
    if (statement.declaration) {
      for (const name of declaredNames(statement.declaration)) {
        add(name, { name, kind: scope.kinds.get(name) ?? "value" });
      }
      return;
    }
    const listTypeOnly = statement.exportKind === "type";
    const source = statement.source?.value;
    for (const specifier of statement.specifiers) {
      const name = nameOf(specifier.exported);
      const local = nameOf(specifier.local);
      const typeOnly = listTypeOnly || specifier.exportKind === "type";
      if (source === undefined) {
        add(name, resolve(scope, name, [local], typeOnly));
      } else {
        add(name, { name, source, imported: local, typeOnly });
      }
    }
  } else if (statement.type === "ExportDefaultDeclaration") {
    add("default", resolveDefault(scope, "default", statement.declaration));
  } else if (statement.type === "TSExportAssignment") {
    add("export=", resolveDefault(scope, "export=", statement.expression));
  } else if (statement.type === "ExportAllDeclaration") {
    const typeOnly = statement.exportKind === "type";
    const source = statement.source.value;
    if (statement.exported) {
      const name = nameOf(statement.exported);
      add(name, { name, source, imported: "*", typeOnly });
    } else {
      stars.push({ source, typeOnly });
    }
  } else if (statement.type === "TSImportEqualsDeclaration") {
    if (statement.isExport) {
      const name = statement.id.name;
      add(name, aliasEntry(scope, name, statement));
    }
  } else if (scope.exportContext) {
    for (const name of declaredNames(statement)) {
      add(name, { name, kind: scope.kinds.get(name) ?? "value" });
    }
  }
}

function scopeOf(
  statements: Statement[],
  parent: Scope | undefined,
  ambient: boolean,
): Scope {
  const scope: Scope = {
    statements,
    parent,
    ambient,
    // spec: TypeScript's ExportContext: an ambient file or namespace
    // without `export { … }`, `export *`, `export =` or `export default`
    // of an expression.
    exportContext: ambient && !statements.some(isExportDeclaration),
    kinds: new Map(),
    namespaces: new Map(),
    bindings: new Map(),
  };
  for (const statement of statements) declare(scope, statement);
  return scope;
}

function declare(scope: Scope, statement: Statement): void {
  if (statement.type === "ImportDeclaration") {
    const source = statement.source.value;
    const declarationTypeOnly = statement.importKind === "type";
    for (const specifier of statement.specifiers) {
      const imported =
        specifier.type === "ImportSpecifier"
          ? nameOf(specifier.imported)
          : specifier.type === "ImportDefaultSpecifier"
            ? "default"
            : "*";
      const typeOnly =
        declarationTypeOnly ||
        (specifier.type === "ImportSpecifier" &&
          specifier.importKind === "type");
      scope.bindings.set(specifier.local.name, {
        kind: "import",
        source,
        imported,
        typeOnly,
      });
    }
  } else if (statement.type === "TSImportEqualsDeclaration") {
    const reference = statement.moduleReference;
    const typeOnly = statement.importKind === "type";
    scope.bindings.set(
      statement.id.name,
      reference.type === "TSExternalModuleReference"
        ? {
            kind: "import",
            source: reference.expression.value,
            imported: "*",
            typeOnly,
          }
        : { kind: "alias", reference, typeOnly },
    );
  } else if (statement.type === "ExportNamedDeclaration") {
    if (statement.declaration) declare(scope, statement.declaration);
  } else if (statement.type === "ExportDefaultDeclaration") {
    const declaration = statement.declaration;
    if (isDefaultDeclaration(declaration) && declaration.id) {
      const isType = declaration.type === "TSInterfaceDeclaration";
      setKind(scope, declaration.id.name, isType ? "type" : "value");
    }
  } else if (statement.type === "TSModuleDeclaration") {
    if (statement.id.type !== "Identifier" || statement.global) return;
    const name = statement.id.name;
    const declarations = scope.namespaces.get(name);
    if (declarations) declarations.push(statement);
    else scope.namespaces.set(name, [statement]);
    const state = moduleState(statement, enclosing(scope), new Map());
    setKind(scope, name, state === NON_INSTANTIATED ? "type" : "value");
  } else if (
    statement.type === "TSInterfaceDeclaration" ||
    statement.type === "TSTypeAliasDeclaration"
  ) {
    setKind(scope, statement.id.name, "type");
  } else {
    for (const name of declaredNames(statement)) {
      setKind(scope, name, "value");
    }
  }
}

function enclosing(scope: Scope): Statement[][] {
  const lists: Statement[][] = [];
  for (
    let current: Scope | undefined = scope;
    current;
    current = current.parent
  ) {
    lists.push(current.statements);
  }
  return lists;
}

function setKind(scope: Scope, name: string, kind: ExportKind): void {
  if (scope.kinds.get(name) !== "value") scope.kinds.set(name, kind);
}

// spec: `declare module "a"` and `declare global` augment other modules
// and the global scope, so they bind no name here.
function declaredNames(statement: Statement): string[] {
  if (statement.type === "VariableDeclaration") {
    return statement.declarations.flatMap((declarator) =>
      extractIdentifiers(declarator.id).map((id) => id.name),
    );
  }
  if (statement.type === "TSModuleDeclaration") {
    return statement.id.type === "Identifier" && !statement.global
      ? [statement.id.name]
      : [];
  }
  if (
    statement.type === "FunctionDeclaration" ||
    statement.type === "TSDeclareFunction" ||
    statement.type === "ClassDeclaration" ||
    statement.type === "TSEnumDeclaration" ||
    statement.type === "TSInterfaceDeclaration" ||
    statement.type === "TSTypeAliasDeclaration"
  ) {
    return statement.id ? [statement.id.name] : [];
  }
  return [];
}

function resolveDefault(
  scope: Scope,
  name: string,
  declaration: ExportDefaultDeclaration["declaration"],
): LocalExport | ReExport {
  if (isDefaultDeclaration(declaration)) {
    const isType = declaration.type === "TSInterfaceDeclaration";
    return { name, kind: isType ? "type" : "value" };
  }
  const path = entityPath(declaration);
  return path ? resolve(scope, name, path, false) : { name, kind: "value" };
}

function aliasEntry(
  scope: Scope,
  name: string,
  statement: TSImportEqualsDeclaration,
): LocalExport | ReExport {
  const reference = statement.moduleReference;
  const typeOnly = statement.importKind === "type";
  if (reference.type === "TSExternalModuleReference") {
    return {
      name,
      source: reference.expression.value,
      imported: "*",
      typeOnly,
    };
  }
  return resolve(scope, name, entityNames(reference), typeOnly);
}

// spec: TypeScript's checker gives a name it can't resolve, such as a
// global, a value's flags.
function resolve(
  scope: Scope,
  name: string,
  path: string[],
  typeOnly: boolean,
  depth = 0,
): LocalExport | ReExport {
  const [first, ...members] = path;
  for (
    let current: Scope | undefined = scope;
    current && first !== undefined;
    current = current.parent
  ) {
    const binding = current.bindings.get(first);
    if (binding) {
      const onlyType = typeOnly || binding.typeOnly;
      if (binding.kind === "alias") {
        if (depth > 16) break;
        const target = [...entityNames(binding.reference), ...members];
        return resolve(current, name, target, onlyType, depth + 1);
      }
      if (members.length === 0) {
        return {
          name,
          source: binding.source,
          imported: binding.imported,
          typeOnly: onlyType,
        };
      }
      if (binding.imported === "*" && members.length === 1) {
        const imported = members[0] ?? "";
        return { name, source: binding.source, imported, typeOnly: onlyType };
      }
      break;
    }
    const kind = current.kinds.get(first);
    if (kind === undefined) continue;
    if (members.length === 0) {
      return { name, kind: typeOnly ? "type" : kind };
    }
    const member = memberOf(current, first, members, typeOnly, depth);
    if (member) return { ...member, name };
    break;
  }
  return { name, kind: typeOnly ? "type" : "value" };
}

// `export import a = N.b` exports what `N` exports as `b`, so a member is
// looked up among the namespace's own exports.
function memberOf(
  scope: Scope,
  namespace: string,
  path: string[],
  typeOnly: boolean,
  depth: number,
): LocalExport | ReExport | undefined {
  const [member, ...rest] = path;
  if (member === undefined) return undefined;
  for (const declaration of scope.namespaces.get(namespace) ?? []) {
    const body = declaration.body;
    if (!body) continue;
    const nested = body.type === "TSModuleDeclaration";
    const inner = scopeOf(
      nested ? [body] : body.body,
      scope,
      scope.ambient || declaration.declare === true,
    );
    // `namespace A.B {}` exports `B` from `A`, as `export namespace B` would.
    const found = nested
      ? nameOf(body.id) === member
        ? { name: member, kind: inner.kinds.get(member) ?? "type" }
        : undefined
      : exportOf(inner, member);
    if (!found) continue;
    if (rest.length === 0) {
      return "source" in found
        ? { ...found, typeOnly: typeOnly || found.typeOnly }
        : { name: found.name, kind: typeOnly ? "type" : found.kind };
    }
    if ("source" in found) return undefined;
    return resolve(inner, found.name, [member, ...rest], typeOnly, depth + 1);
  }
  return undefined;
}

function exportOf(
  scope: Scope,
  name: string,
): LocalExport | ReExport | undefined {
  let found: LocalExport | ReExport | undefined;
  const add = (exported: string, entry: LocalExport | ReExport): void => {
    if (exported === name) found ??= entry;
  };
  for (const statement of scope.statements) {
    tableEntries(statement, scope, add, []);
    if (found) return found;
  }
  return undefined;
}

function moduleState(
  node: TSModuleDeclaration,
  scopes: Statement[][],
  visited: Map<object, number | undefined>,
): number {
  const body = node.body;
  if (!body) return INSTANTIATED;
  if (body.type === "TSModuleDeclaration") {
    return cachedState(body, scopes, visited);
  }
  return cachedState(body, [body.body, ...scopes], visited);
}

// spec: TypeScript's getModuleInstanceStateCached: a node met again while
// its own state is computed counts as not instantiated.
function cachedState(
  node: Statement | { type: "TSModuleBlock"; body: Statement[] },
  scopes: Statement[][],
  visited: Map<object, number | undefined>,
): number {
  if (visited.has(node)) return visited.get(node) ?? NON_INSTANTIATED;
  visited.set(node, undefined);
  const state = stateOf(node, scopes, visited);
  visited.set(node, state);
  return state;
}

function stateOf(
  node: Statement | { type: "TSModuleBlock"; body: Statement[] },
  scopes: Statement[][],
  visited: Map<object, number | undefined>,
): number {
  if (
    node.type === "TSInterfaceDeclaration" ||
    node.type === "TSTypeAliasDeclaration" ||
    node.type === "ImportDeclaration"
  ) {
    return NON_INSTANTIATED;
  }
  if (node.type === "TSEnumDeclaration") {
    return node.const ? CONST_ENUM_ONLY : INSTANTIATED;
  }
  if (node.type === "TSImportEqualsDeclaration") {
    return node.isExport ? INSTANTIATED : NON_INSTANTIATED;
  }
  if (node.type === "ExportDefaultDeclaration") {
    return node.declaration.type === "TSInterfaceDeclaration"
      ? NON_INSTANTIATED
      : INSTANTIATED;
  }
  if (node.type === "ExportNamedDeclaration") {
    if (node.declaration) {
      return cachedState(node.declaration, scopes, visited);
    }
    if (node.source) return INSTANTIATED;
    let state = NON_INSTANTIATED;
    for (const specifier of node.specifiers) {
      const local = specifier.local;
      const target =
        local.type === "Identifier"
          ? aliasTargetState(local.name, scopes, visited)
          : INSTANTIATED;
      if (target > state) state = target;
      if (state === INSTANTIATED) return state;
    }
    return state;
  }
  if (node.type === "TSModuleBlock") {
    let state = NON_INSTANTIATED;
    for (const statement of node.body) {
      const child = cachedState(statement, scopes, visited);
      if (child === INSTANTIATED) return INSTANTIATED;
      if (child === CONST_ENUM_ONLY) state = CONST_ENUM_ONLY;
    }
    return state;
  }
  if (node.type === "TSModuleDeclaration") {
    return moduleState(node, scopes, visited);
  }
  return INSTANTIATED;
}

// spec: TypeScript's getModuleInstanceStateForAliasTarget, which looks the
// name up in each enclosing block, innermost first.
function aliasTargetState(
  name: string,
  scopes: Statement[][],
  visited: Map<object, number | undefined>,
): number {
  for (let level = 0; level < scopes.length; level++) {
    let found: number | undefined;
    for (const statement of scopes[level] ?? []) {
      if (!hasName(statement, name)) continue;
      const state = cachedState(statement, scopes.slice(level), visited);
      if (found === undefined || state > found) found = state;
      if (found === INSTANTIATED) return found;
      if (statement.type === "TSImportEqualsDeclaration") found = INSTANTIATED;
    }
    if (found !== undefined) return found;
  }
  return INSTANTIATED;
}

function hasName(statement: Statement, name: string): boolean {
  if (statement.type === "ExportNamedDeclaration") {
    return statement.declaration ? hasName(statement.declaration, name) : false;
  }
  if (statement.type === "ExportDefaultDeclaration") {
    const declaration = statement.declaration;
    return isDefaultDeclaration(declaration) && declaration.id?.name === name;
  }
  if (statement.type === "VariableDeclaration") {
    return statement.declarations.some(
      (declarator) =>
        declarator.id.type === "Identifier" && declarator.id.name === name,
    );
  }
  if (statement.type === "TSImportEqualsDeclaration") {
    return statement.id.name === name;
  }
  return declaredNames(statement).includes(name);
}

// spec: TypeScript parses these four after `export default` as
// declarations, and anything else as an ExportAssignment.
function isDefaultDeclaration(
  declaration: ExportDefaultDeclaration["declaration"],
): declaration is Extract<
  ExportDefaultDeclaration["declaration"],
  {
    type:
      | "FunctionDeclaration"
      | "TSDeclareFunction"
      | "ClassDeclaration"
      | "TSInterfaceDeclaration";
  }
> {
  return (
    declaration.type === "FunctionDeclaration" ||
    declaration.type === "TSDeclareFunction" ||
    declaration.type === "ClassDeclaration" ||
    declaration.type === "TSInterfaceDeclaration"
  );
}

// spec: TypeScript's isAnExternalModuleIndicatorNode.
function isModuleIndicator(statement: Statement): boolean {
  if (statement.type === "TSImportEqualsDeclaration") {
    return (
      statement.isExport ||
      statement.moduleReference.type === "TSExternalModuleReference"
    );
  }
  return (
    statement.type === "ImportDeclaration" ||
    statement.type === "ExportNamedDeclaration" ||
    statement.type === "ExportDefaultDeclaration" ||
    statement.type === "ExportAllDeclaration" ||
    statement.type === "TSExportAssignment"
  );
}

// spec: TypeScript's ExportDeclaration and ExportAssignment, whose
// `export default` is one of an expression, not of a declaration.
function isExportDeclaration(statement: Statement): boolean {
  if (statement.type === "ExportNamedDeclaration") {
    return !statement.declaration;
  }
  if (statement.type === "ExportDefaultDeclaration") {
    return !isDefaultDeclaration(statement.declaration);
  }
  return (
    statement.type === "ExportAllDeclaration" ||
    statement.type === "TSExportAssignment"
  );
}

function entityPath(expression: Expression | Super): string[] | undefined {
  if (expression.type === "Identifier") return [expression.name];
  if (
    expression.type === "MemberExpression" &&
    !expression.computed &&
    expression.property.type === "Identifier"
  ) {
    const object = entityPath(expression.object);
    return object ? [...object, expression.property.name] : undefined;
  }
  return undefined;
}

function entityNames(name: EntityName): string[] {
  return name.type === "Identifier"
    ? [name.name]
    : [...entityNames(name.left), name.right.name];
}

function nameOf(node: Identifier | StringLiteral): string {
  return node.type === "Identifier" ? node.name : node.value;
}
