import { parseProgram } from "./acorn-bridge";
import type { ParserConstructor } from "./acorn-internals";
import type { Comment } from "./comments";
import { setSource } from "./locator";
import type { ParseModuleOptions } from "./options";
import type { Comment as EstreeComment, Program } from "./types/estree";

export function parseModuleWith(
  source: string,
  options: ParseModuleOptions,
  typescript: ParserConstructor | undefined,
): Program & { comments: EstreeComment[] } {
  setSource(source);
  const dts = options.dts ?? false;
  const root: { comments: Comment[] } = { comments: [] };
  const program = parseProgram(
    {
      isTypeScript: dts || (options.typescript ?? false),
      typescript,
      loc: options.loc ?? false,
      comments: options.comments ?? true,
      ambient: dts,
      root,
    },
    source,
  );
  // The array onComment filled during the parse: listing every comment
  // costs no second pass over the attached ones.
  return Object.assign(program, { comments: root.comments });
}
