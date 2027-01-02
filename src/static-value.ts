// What svelte's analyzer knows of an expression's value without running
// it, from its phases/scope.js. svelte is MIT licensed.
import type { Binding } from "./scope";
import { ScopeFacts, type ScopesInternal } from "./scope-warnings";
import { skipTypeWrappers } from "./skip-type-wrappers";
import type { BinaryOperator, UnaryOperator } from "./types/estree";
import type { AST } from "./types/svelte-ast";

const UNKNOWN = Symbol("unknown");
const VALUE_RUNES = new Set([
  "$state",
  "$state.raw",
  "$state.deep",
  "$derived",
  "$derived.deep",
]);

type Primitive = string | number | bigint | boolean | null | undefined;

const isPrimitive = (value: unknown): value is Primitive =>
  value === null || (typeof value !== "object" && typeof value !== "symbol");

/** Reads an expression's one possible value; `null` if svelte can't tell. */
export type ReadStatic = (
  expression: AST.SvelteNode,
) => { value: Primitive } | null;

export function staticReader(
  ast: AST.Root,
  runes: boolean,
  scopes: () => ScopesInternal,
): ReadStatic {
  let analyzed: ScopeFacts | undefined;
  const reading = new Set<Binding>();

  const read: ReadStatic = (expression) => {
    const values = new Set<unknown>();
    collect(expression, values);
    const [value] = values;
    return values.size === 1 && isPrimitive(value) ? { value } : null;
  };

  function facts(): ScopeFacts {
    if (analyzed === undefined) {
      analyzed = new ScopeFacts(scopes());
      if (runes) analyzed.exportedNames(ast);
      analyzed.countLoops();
    }
    return analyzed;
  }

  function collect(expression: AST.SvelteNode, values: Set<unknown>): void {
    const node = skipTypeWrappers(expression);
    // eslint-disable-next-line typescript/switch-exhaustiveness-check -- svelte knows no value of the rest
    switch (node.type) {
      case "Literal":
        values.add(isPrimitive(node.value) ? node.value : UNKNOWN);
        return;
      case "Identifier": {
        const reference = facts().scopes.referenceOf(node);
        const binding = reference?.binding ?? null;
        if (binding === null && node.name === "undefined") {
          values.add(undefined);
          return;
        }
        if (binding === null || reference?.store || reading.has(binding)) {
          break;
        }
        const { initial } = binding;
        if (initial === null || binding.prop != null) break;
        if (updated(binding)) break;
        reading.add(binding);
        collect(initial, values);
        reading.delete(binding);
        return;
      }
      case "TemplateLiteral": {
        let text = node.quasis[0]?.value.cooked ?? "";
        for (const [i, inner] of node.expressions.entries()) {
          const known = read(inner);
          if (known === null) {
            values.add(UNKNOWN);
            return;
          }
          text += `${known.value}${node.quasis[i + 1]?.value.cooked ?? ""}`;
        }
        values.add(text);
        return;
      }
      case "UnaryExpression": {
        if (node.operator === "void") {
          values.add(undefined);
          return;
        }
        const known = read(node.argument);
        if (known === null) break;
        values.add(attempt(() => unary(node.operator, known.value)));
        return;
      }
      case "BinaryExpression": {
        const left = read(node.left);
        const right = read(node.right);
        if (left === null || right === null) break;
        values.add(
          attempt(() => binary(node.operator, left.value, right.value)),
        );
        return;
      }
      case "LogicalExpression": {
        const left = read(node.left);
        if (left === null) collect(node.left, values);
        else if (
          node.operator === "&&"
            ? !left.value
            : node.operator === "||"
              ? left.value
              : left.value != null
        ) {
          values.add(left.value);
          return;
        }
        collect(node.right, values);
        return;
      }
      case "ConditionalExpression": {
        const test = read(node.test);
        if (test === null || test.value) collect(node.consequent, values);
        if (test === null || !test.value) collect(node.alternate, values);
        return;
      }
      case "CallExpression": {
        const rune = facts().rune(node);
        const [argument] = node.arguments;
        if (rune !== null && VALUE_RUNES.has(rune)) {
          if (argument) collect(argument, values);
          else values.add(undefined);
          return;
        }
        if (
          (rune === "$derived.by" || rune === "$derived.deep.by") &&
          argument?.type === "ArrowFunctionExpression" &&
          argument.body.type !== "BlockStatement"
        ) {
          collect(argument.body, values);
          return;
        }
        break;
      }
    }
    values.add(UNKNOWN);
  }

  function updated(binding: Binding): boolean {
    return (
      facts().reassigned(binding) ||
      binding.references.some((reference) => reference.mutates)
    );
  }

  return read;
}

// svelte reads branches that may never run, so one that throws is unknown.
function attempt(run: () => unknown): unknown {
  try {
    return run();
  } catch {
    return UNKNOWN;
  }
}

function unary(operator: UnaryOperator, value: Primitive): unknown {
  // eslint-disable-next-line typescript/switch-exhaustiveness-check -- `delete` has no known value, and `void` is read before
  switch (operator) {
    case "!":
      return !value;
    case "-":
      return typeof value === "bigint" ? -value : -Number(value);
    case "+":
      return Number(value);
    case "~":
      return typeof value === "bigint" ? ~value : ~Number(value);
    case "typeof":
      return typeof value;
    default:
      return UNKNOWN;
  }
}

function binary(
  operator: BinaryOperator,
  left: Primitive,
  right: Primitive,
): unknown {
  // eslint-disable-next-line typescript/switch-exhaustiveness-check -- the rest need both sides, below
  switch (operator) {
    case "===":
      return left === right;
    case "!==":
      return left !== right;
    case "==":
      // eslint-disable-next-line eqeqeq -- the source's own operator
      return left == right;
    case "!=":
      // eslint-disable-next-line eqeqeq -- the source's own operator
      return left != right;
  }
  if (left == null || right == null) return UNKNOWN;
  // eslint-disable-next-line typescript/switch-exhaustiveness-check -- svelte's bitwise operators and `in` count as unknown here
  switch (operator) {
    case "<":
      return left < right;
    case "<=":
      return left <= right;
    case ">":
      return left > right;
    case ">=":
      return left >= right;
    case "+":
      return typeof left === "string" || typeof right === "string"
        ? `${left}${right}`
        : Number(left) + Number(right);
    case "-":
      return Number(left) - Number(right);
    case "*":
      return Number(left) * Number(right);
    case "/":
      return Number(left) / Number(right);
    case "%":
      return Number(left) % Number(right);
    default:
      return UNKNOWN;
  }
}
