import type { ModuleExports } from "./module-exports";

/**
 * Options for {@link parse}. The defaults give svelte's own output, minus
 * `loc` and `name_loc`.
 */
export interface ParseOptions {
  /**
   * Add `loc` (line/column) to script and expression nodes, and `name_loc`
   * to elements, attributes and directives, as svelte does. Off by default:
   * it makes parsing slower and the AST larger.
   */
  loc?: boolean;
  /**
   * Parse `<style>` into rules and selectors (`css.children`). With `false`,
   * `css` still has its `start`, `end` and `content`, but `children` and
   * `comments` are empty and CSS syntax errors aren't reported.
   * Default `true`.
   */
  css?: boolean;
  /**
   * Parse each `<script>`'s JavaScript or TypeScript. With `false`, scripts
   * keep their attributes and bounds, and `content` is a `Program` with its
   * `start` and `end` but an empty `body`; their comments aren't in
   * `comments`, and their syntax errors aren't reported. Expressions in the
   * markup are still parsed. Default `true`.
   */
  script?: boolean;
  /**
   * Collect JavaScript comments, in scripts, expressions and tags, into
   * `comments` and attach them to nodes as `leadingComments` and
   * `trailingComments`. With `false`, `comments` is empty and no node has
   * either field, including the HTML comment before a `<script>` that
   * svelte copies into its `content.leadingComments`; HTML comments in the
   * markup and CSS comments are kept. Default `true`.
   */
  comments?: boolean;
}

/** Options for {@link parseModule}. */
export interface ParseModuleOptions {
  /** Parse TypeScript. Default `false`. */
  typescript?: boolean;
  /**
   * Parse TypeScript as a declaration file, a `.d.ts`: the top level is
   * ambient, as inside `declare module "a" { … }`, so `export const a:
   * number;` needs no initializer and a function or method no body.
   * Implies `typescript`. Default `false`.
   */
  dts?: boolean;
  /** Add `loc` (line/column) to every node. Default `false`. */
  loc?: boolean;
  /**
   * Collect comments into the `Program`'s `comments` and attach them as
   * `leadingComments`/`trailingComments`. With `false`, `comments` is
   * empty and no node has either field. Default `true`.
   */
  comments?: boolean;
}

/** Options for {@link parseExports}. */
export interface ParseExportsOptions {
  /** Parse TypeScript. Default `false`. */
  typescript?: boolean;
  /**
   * Read the module as a declaration file, a `.d.ts`, as
   * {@link ParseModuleOptions.dts} parses it, with TypeScript's rules for
   * which of its declarations it exports. Implies `typescript`.
   * Default `false`.
   */
  dts?: boolean;
}

/** Options for {@link followExports}. */
export interface FollowExportsOptions {
  /** Returns a file's source, or `undefined` when it can't be read. */
  read: (file: string) => string | undefined;
  /**
   * Returns the file a module specifier names, from the file that
   * imports it, or `undefined` when it names nothing to follow.
   */
  resolve: (specifier: string, fromFile: string) => string | undefined;
  /**
   * Parse every file as TypeScript, or none. By default, a file ending in
   * `.ts`, `.tsx`, `.mts` or `.cts` is TypeScript.
   */
  typescript?: boolean;
  /**
   * Read every file as a declaration file, or none. By default, a file
   * ending in `.d.ts`, `.d.mts` or `.d.cts` is one.
   */
  dts?: boolean;
  /**
   * Each file's {@link parseExports} result, or `undefined` when `read`
   * couldn't read it, filled as files are read. Pass one `Map` to calls
   * with the same `read`, `typescript` and `dts` to read and parse each
   * file once.
   */
  cache?: Map<string, ModuleExports | undefined>;
}

/** Options for {@link parseImportsExports}. */
export interface ParseImportsExportsOptions {
  /**
   * Parse TypeScript, e.g. `import type`, `export type` and
   * `import a = require("a")`. Default `false`.
   */
  typescript?: boolean;
  /**
   * Return the `export` statements that export the module's own bindings,
   * such as `export let a`, `export function b() {}`, `export { c }` and
   * `export default d`. With `false`, only imports and the exports that
   * have a `from`, such as `export * from "e"` and `export { f } from "f"`,
   * are returned, and the rest is skipped like other code, which is faster
   * when most statements are exported, as in a component's props.
   * Default `true`.
   */
  localExports?: boolean;
}

/**
 * TypeScript support for {@link createParser} and {@link
 * createModuleParser}, from `svelte-ast/typescript`.
 */
export interface TypeScriptSupport {
  readonly support: "typescript";
}

/**
 * HTML's named character references for {@link createParser},
 * from `svelte-ast/entities`.
 */
export interface EntitySupport {
  readonly support: "entities";
}
