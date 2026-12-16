import { js_parse_error } from "./errors";
import { fieldsOf } from "./nodes";
import { ParseError } from "./parse-error";
import type { TemplateParserState } from "./state";
import type { AST } from "./types/svelte-ast";

const HINTED_CODES = new Set(["js_parse_error", "expected_token"]);

// compat: since 5.59.2, svelte retries a JavaScript component's failed
// parse as TypeScript, and hints at a missing `lang="ts"` when the retry
// succeeds and finds TypeScript; the error keeps its place. Returns when
// there's no hint, for the caller to rethrow the error.
export function hintTypeScript(
  error: unknown,
  state: TemplateParserState,
  retry: () => AST.Root,
): void {
  if (
    state.isTypeScript ||
    !state.typescript ||
    !(error instanceof ParseError) ||
    !HINTED_CODES.has(error.code)
  ) {
    return;
  }
  let root: AST.Root;
  try {
    root = retry();
  } catch {
    return;
  }
  if (!hasTypeScript(root)) return;
  const reason =
    error.code === "js_parse_error" ? error.reason : "Unexpected token";
  js_parse_error(
    error.position?.[0] ?? null,
    `${reason} (did you forget to add \`lang="ts"\`?)`,
  );
}

// Whether the tree has a TypeScript node and no Flow-style cast, `(a: T)`,
// which acorn reads and TypeScript doesn't. It reads every field, as
// svelte's walker does, and descends only into nodes and arrays of them.
function hasTypeScript(root: AST.Root): boolean {
  let found = false;
  const stack: object[] = [root];
  while (stack.length > 0) {
    const fields = fieldsOf(stack.pop() ?? {});
    const { type } = fields;
    if (typeof type !== "string") continue;
    if (type === "TSTypeCastExpression") return false;
    if (type.startsWith("TS")) found = true;
    for (const key in fields) pushObjects(stack, fields[key]);
  }
  return found;
}

function pushObjects(stack: object[], value: unknown): void {
  if (!Array.isArray(value)) {
    if (typeof value === "object" && value !== null) stack.push(value);
    return;
  }
  for (let i = 0; i < value.length; i++) {
    const item: unknown = value[i];
    if (typeof item === "object" && item !== null) stack.push(item);
  }
}
