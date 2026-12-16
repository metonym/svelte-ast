import { readPattern } from "./context";
import {
  const_tag_invalid_expression,
  debug_tag_invalid_arguments,
  expected_tag,
  render_tag_invalid_expression,
} from "./errors";
import { readExpression } from "./expression";
import {
  REGEX_WHITESPACE_THEN_CLOSING_BRACE,
  type TemplateParserState,
} from "./state";
import type {
  Expression,
  Identifier,
  Pattern,
  VariableDeclarator,
} from "./types/estree";
import type { AST } from "./types/svelte-ast";

const REGEX_LINE_END = /[\n\r\u2028\u2029]/g;
const REGEX_WHITESPACE = /\s/;

function isCall(
  expression: Expression,
): expression is AST.RenderTag["expression"] {
  return (
    expression.type === "CallExpression" ||
    (expression.type === "ChainExpression" &&
      expression.expression.type === "CallExpression")
  );
}

// A `{@const}` declarator ends past the parentheses around its `init`,
// which `init.end` (`from`) isn't, but not past the comments after them,
// which `end` is.
function declaratorEndOf(source: string, from: number, end: number): number {
  // compat: svelte 5.59.2 walks back from `end` over whitespace and
  // comments. Scanning forward finds the same position without the
  // `comments` array, which is empty with `comments: false`.
  let last = from;
  let i = from;
  while (i < end) {
    if (source.startsWith("/*", i)) {
      const close = source.indexOf("*/", i + 2);
      i = close === -1 ? end : close + 2;
    } else if (source.startsWith("//", i)) {
      REGEX_LINE_END.lastIndex = i;
      i = REGEX_LINE_END.exec(source) ? REGEX_LINE_END.lastIndex : end;
    } else {
      if (!REGEX_WHITESPACE.test(source.charAt(i))) last = i + 1;
      i += 1;
    }
  }
  return last;
}

export function readSpecialTag(
  state: TemplateParserState,
  start: number,
): void {
  if (state.eat("html")) {
    state.requireWhitespace();
    const expression = readExpression(state);
    state.eatClosingBrace();
    state.append({ type: "HtmlTag", start, end: state.index, expression });
  } else if (state.eat("debug")) {
    const identifiers: Identifier[] = [];
    if (!state.read(REGEX_WHITESPACE_THEN_CLOSING_BRACE)) {
      const expression = readExpression(state);
      const nodes =
        expression.type === "SequenceExpression"
          ? expression.expressions
          : [expression];
      for (const node of nodes) {
        if (node.type !== "Identifier") debug_tag_invalid_arguments(node.start);
        identifiers.push(node);
      }
      state.eatClosingBrace();
    }
    state.append({ type: "DebugTag", start, end: state.index, identifiers });
  } else if (state.eat("const")) {
    state.requireWhitespace();
    const id = readPattern(state);
    state.allowWhitespace();
    state.eat("=", true);
    state.allowWhitespace();

    const expressionStart = state.index;
    const init = readExpression(state);
    const declaratorEnd = declaratorEndOf(state.source, init.end, state.index);
    if (
      init.type === "SequenceExpression" &&
      !state.source.slice(expressionStart, init.start).includes("(")
    ) {
      const_tag_invalid_expression(init);
    }
    state.eatClosingBrace();

    const declarator: VariableDeclarator & { id: Pattern; init: Expression } = {
      type: "VariableDeclarator",
      id,
      init,
      start: id.start,
      end: declaratorEnd,
    };

    state.append({
      type: "ConstTag",
      start,
      end: state.index,
      declaration: {
        type: "VariableDeclaration",
        kind: "const",
        declarations: [declarator],
        start: start + 2,
        end: state.index - 1,
      },
    });
  } else if (state.eat("render")) {
    state.requireWhitespace();
    const expression = readExpression(state);
    if (!isCall(expression)) render_tag_invalid_expression(expression);
    state.eatClosingBrace();
    state.append({
      type: "RenderTag",
      start,
      end: state.index,
      expression,
    });
  } else {
    expected_tag(state.index);
  }
}
