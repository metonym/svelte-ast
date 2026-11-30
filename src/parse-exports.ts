import { jsdocTypes } from "./jsdoc-types";
import { exportsOf, type ModuleExports } from "./module-exports";
import type { ParseExportsOptions } from "./options";
import { parseModuleWith } from "./parse-module-with";
import { TypeScriptParser } from "./typescript-parser";

/**
 * Reads a module's export table from its source alone, without the
 * modules it imports: the names its declarations export, each a value or
 * only a type, the names it exports from other modules, and its `export
 * *` sources. With `dts: true`, it follows TypeScript's rules for a
 * `.d.ts`: every top-level declaration is exported unless the file has an
 * `export { … }`, `export *`, `export =` or `export default` of an
 * expression, and a file without an import or an export is a script that
 * exports nothing.
 *
 * Throws a {@link ParseError} (`js_parse_error`) on a syntax error.
 *
 * @example
 * ```ts
 * import { parseExports } from "svelte-ast";
 *
 * const { locals, reExports } = parseExports(
 *   'interface Props {}\nexport const a: number;\nexport * as b from "./b";',
 *   { dts: true },
 * );
 * locals; // [{ name: "a", kind: "value" }], since `export *` is there
 * reExports;
 * // [{ name: "b", source: "./b", imported: "*", typeOnly: false }]
 * ```
 */
export function parseExports(
  source: string,
  options: ParseExportsOptions = {},
): ModuleExports {
  const dts = options.dts ?? false;
  const typescript = dts || (options.typescript ?? false);
  const program = parseModuleWith(
    source,
    { typescript, dts, comments: !typescript },
    TypeScriptParser,
  );
  const types = typescript
    ? []
    : jsdocTypes(source, program.body, program.comments ?? []);
  return exportsOf(program.body, dts, types);
}
