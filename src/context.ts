import { parsePatternAt, parseTypeAnnotationAt } from "./acorn-bridge";
import { expected_pattern } from "./errors";
import { assertType } from "./nodes";
import type { TemplateParserState } from "./state";
import type { Pattern } from "./types/estree";
import type { TSTypeAnnotation, TypeNode } from "./types/typescript";

export function readPattern(state: TemplateParserState): Pattern {
  const id = state.readIdentifierName();

  if (id.name !== "")
    return { ...id, typeAnnotation: readTypeAnnotation(state) };

  if (!state.match("{") && !state.match("[")) expected_pattern(state.index);

  const pattern = parsePatternAt(state, state.source, state.index);
  assertType(pattern, "ObjectPattern", "ArrayPattern");
  state.index = pattern.end;
  const typeAnnotation = readTypeAnnotation(state);
  pattern.typeAnnotation = typeAnnotation;
  if (typeAnnotation) pattern.end = typeAnnotation.end;
  return pattern;
}

function readTypeAnnotation(
  state: TemplateParserState,
): TSTypeAnnotation | undefined {
  const start = state.index;
  state.allowWhitespace();

  // In JavaScript, the `:` is left for the error after the pattern.
  if (!state.isTypeScript || !state.match(":")) {
    state.index = start;
    return undefined;
  }

  const { typeAnnotation, end } = parseTypeAnnotationAt(
    state,
    state.source,
    state.index,
  );
  state.index = end;
  return {
    type: "TSTypeAnnotation",
    start,
    end,
    // compat: svelte reads a type, which can't be a predicate.
    // eslint-disable-next-line typescript/consistent-type-assertions -- tsParseTypeAnnotation's result without a return type's predicate
    typeAnnotation: typeAnnotation as TypeNode,
  };
}
