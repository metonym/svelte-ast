import { hasLineBreak } from "./acorn-internals";
import type { Comment, ProgramBody } from "./types/estree";

// spec: TypeScript's JSDoc tag starts at an `@` after whitespace or a `*`.
const TYPE_TAG = /(?<=^|[\s*])@(typedef|callback)\b/g;
const TRIVIA = /[\s*]*/y;
export interface JsdocType {
  name: string;
  start: number;
}

const NAME = /[\p{ID_Start}$_][\p{ID_Continue}$\u200c\u200d]*/uy;

// spec: TypeScript exports each `@typedef` and `@callback` of a JavaScript
// module's `/** … */` comments that lead a top-level statement or the end
// of the file; one on the line where the statement before it ends trails
// that statement, and one inside a statement declares nothing.
export function jsdocTypes(
  source: string,
  body: ProgramBody[],
  comments: Comment[],
): JsdocType[] {
  const types: JsdocType[] = [];
  let next = 0;
  let previousEnd = 0;
  for (const comment of comments) {
    let statement = body[next];
    while (statement && statement.end <= comment.start) {
      previousEnd = statement.end;
      statement = body[++next];
    }
    if (statement && statement.start < comment.end) continue;
    if (!isJsdoc(source, comment)) continue;
    // spec: TypeScript collects leading comments from the start of the
    // file, or else only after a line break.
    if (previousEnd > 0 && !hasLineBreak(source, previousEnd, comment.start)) {
      continue;
    }
    const text = source.slice(comment.start + 3, comment.end - 2);
    for (const name of typeNames(text)) {
      types.push({ name, start: comment.start });
    }
  }
  return types;
}

function isJsdoc(source: string, comment: Comment): boolean {
  return (
    comment.type === "Block" &&
    source.charCodeAt(comment.start + 2) === 42 &&
    source.charCodeAt(comment.start + 3) !== 47
  );
}

function typeNames(text: string): string[] {
  const names: string[] = [];
  for (const match of text.matchAll(TYPE_TAG)) {
    let at = skipTrivia(text, match.index + match[0].length);
    if (match[1] === "typedef" && text.charCodeAt(at) === 123) {
      at = skipTrivia(text, skipBraces(text, at));
    }
    NAME.lastIndex = at;
    const name = NAME.exec(text)?.[0];
    if (name !== undefined) names.push(name);
  }
  return names;
}

function skipTrivia(text: string, from: number): number {
  TRIVIA.lastIndex = from;
  TRIVIA.exec(text);
  return TRIVIA.lastIndex;
}

function skipBraces(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code === 123) depth++;
    else if (code === 125 && --depth === 0) return i + 1;
  }
  return text.length;
}
