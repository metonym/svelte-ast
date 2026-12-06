import { parseComponent } from "./component";
import { xmlEntityNames } from "./html-entities";
import { parseImportsExportsWith } from "./imports-exports";
import type {
  EntitySupport,
  ParseImportsExportsOptions,
  ParseModuleOptions,
  ParseOptions,
  TypeScriptSupport,
} from "./options";
import { parseModuleWith } from "./parse-module-with";
import { parseComponentSections } from "./sections";
import { entityNamesOf, type Support, typeScriptParser } from "./support";
import type { Comment, ModuleDeclaration, Program } from "./types/estree";
import type { AST } from "./types/svelte-ast";

export type { ParseErrorCode } from "./errors";
export { SvelteAstError, type SvelteAstErrorCode } from "./nodes";
export type {
  EntitySupport,
  ParseImportsExportsOptions,
  ParseModuleOptions,
  ParseOptions,
  TypeScriptSupport,
} from "./options";
export { ParseError } from "./parse-error";
export type * from "./types/estree";
export type { AST } from "./types/svelte-ast";
export type * from "./types/typescript";

/** What {@link createParser} parses with, beyond JavaScript and the markup. */
export interface ParserSupport {
  /**
   * `typescript` from `svelte-ast/typescript`. Without it, a component with
   * `<script lang="ts">`, or `parseModule` with `typescript: true`, throws
   * an `Error` rather than parse TypeScript as JavaScript.
   */
  typescript?: TypeScriptSupport;
  /**
   * `entities` from `svelte-ast/entities`. Without it, text and attribute
   * values decode only numeric references, such as `&#169;`, and `&amp;`,
   * `&apos;`, `&gt;`, `&lt;` and `&quot;`; other named references, such
   * as `&copy;`, are left as written.
   */
  entities?: EntitySupport;
}

/** The parsers {@link createParser} returns. */
export interface Parser {
  /** `parse` from `svelte-ast`, with only what the parser was created with. */
  parse(source: string, options?: ParseOptions): AST.Root;
  /**
   * `parseModule` from `svelte-ast`, with only what the parser was
   * created with.
   */
  parseModule(
    source: string,
    options?: ParseModuleOptions,
  ): Program & { comments: Comment[] };
  /**
   * `parseImportsExports` from `svelte-ast`, with only what the parser was
   * created with.
   */
  parseImportsExports(
    source: string,
    options?: ParseImportsExportsOptions,
  ): ModuleDeclaration[];
}

/**
 * Creates `parse`, `parseModule` and `parseImportsExports` that bundle
 * only what's passed in: the TypeScript plugin and the table of HTML's
 * named character references are about a third of svelte-ast's size, and a
 * bundler leaves out whichever isn't imported. With both, they're the
 * same as `svelte-ast`'s.
 *
 * ```ts
 * import { createParser } from "svelte-ast/core";
 * import { typescript } from "svelte-ast/typescript";
 *
 * const { parse, parseModule } = createParser({ typescript });
 * ```
 */
export function createParser(support: ParserSupport = {}): Parser {
  const internal = internalSupport(support);
  const { typescript } = internal;
  return {
    parse: (source, options) => parseComponent(source, options, internal),
    parseModule: (source, options = {}) =>
      parseModuleWith(source, options, typescript),
    parseImportsExports: (source, options = {}) =>
      parseImportsExportsWith(source, options, typescript),
  };
}

/** The parser {@link createSectionsParser} returns. */
export interface SectionsParser {
  /**
   * `parseSections` from `svelte-ast`, with only what the parser was
   * created with.
   */
  parseSections(source: string, options?: ParseOptions): AST.Root;
}

/**
 * Creates `parseSections` that bundles only what's passed in, as {@link
 * createParser} creates `parse`. It's a function of its own so that a
 * bundle with only `createParser` doesn't carry the lexer `parseSections`
 * uses. With both parts, it's the same as `svelte-ast`'s.
 *
 * ```ts
 * import { createSectionsParser } from "svelte-ast/core";
 * import { typescript } from "svelte-ast/typescript";
 *
 * const { parseSections } = createSectionsParser({ typescript });
 * ```
 */
export function createSectionsParser(
  support: ParserSupport = {},
): SectionsParser {
  const internal = internalSupport(support);
  return {
    parseSections: (source, options) =>
      parseComponentSections(source, options, internal),
  };
}

function internalSupport(support: ParserSupport): Support {
  return {
    typescript: typeScriptParser(support.typescript),
    entityNames: entityNamesOf(support.entities) ?? xmlEntityNames,
  };
}
