import type { ParseErrorCode } from "./errors";
import type { BaseExpression, Expression, Node } from "./types/estree";

declare module "./types/estree" {
  interface ExpressionMap {
    ParenthesizedExpression: ParenthesizedExpression;
  }
}

interface ParenthesizedExpression extends BaseExpression {
  type: "ParenthesizedExpression";
  expression: Expression;
}

export function isNode(value: unknown): value is Node {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof fieldsOf(value).type === "string"
  );
}

export function fieldsOf(node: object): Record<string, unknown> {
  // eslint-disable-next-line typescript/consistent-type-assertions -- reads a node's fields by name, which no one node type lists
  return node as Record<string, unknown>;
}

// A null prototype, so a key like `constructor` reads as missing.
export function dict<T>(): Record<string, T> {
  // eslint-disable-next-line typescript/no-unsafe-return -- Object.create is typed any; the declared return type is what callers get
  return Object.create(null);
}

export function mapChildren(node: object, map: (child: Node) => Node): void {
  const fields = fieldsOf(node);
  for (const key in fields) {
    const value = fields[key];
    if (Array.isArray(value)) {
      for (let i = 0; i < value.length; i++) {
        const child: unknown = value[i];
        if (isNode(child)) value[i] = map(child);
      }
    } else if (isNode(value)) {
      fields[key] = map(value);
    }
  }
}

export function assertType<T extends { type: string }, K extends T["type"]>(
  node: T,
  ...types: K[]
): asserts node is Extract<T, { type: K }> {
  if (!types.some((type) => type === node.type)) {
    throw new SvelteAstError(
      "SA_INTERNAL",
      `expected ${types.join(" or ")}, got ${node.type}`,
    );
  }
}

// The package's error class lives here, since nearly every entry loads
// this module already: one of its own would add a module to each.

/** Which failure outside the syntax it is; a code never changes meaning. */
export type SvelteAstErrorCode =
  /** TypeScript was parsed without the support from "svelte-ast/typescript". */
  | "SA_TYPESCRIPT_MISSING"
  /** `followExports` couldn't read the file it started from. */
  | "SA_FOLLOW_UNREADABLE"
  /** A file `followExports` followed has a syntax error. */
  | "SA_FOLLOW_SYNTAX"
  /** A `walk` visitor replaced the node `walk` was called with. */
  | "SA_WALK_REPLACE_ROOT"
  /** A node whose type the walker or the scope analysis doesn't know. */
  | "SA_UNKNOWN_NODE"
  /** A bug in svelte-ast. */
  | "SA_INTERNAL";

/**
 * An error svelte-ast throws, with a stable `code`: an `SA_` code, or, for
 * a `ParseError`, svelte's own.
 */
export class SvelteAstError extends Error {
  readonly code: SvelteAstErrorCode | ParseErrorCode;
  constructor(
    code: SvelteAstErrorCode | ParseErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "SvelteAstError";
    this.code = code;
  }
}
