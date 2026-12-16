import type { Position } from "acorn";

import {
  definePlugin,
  type ExportedNames,
  extendParser,
  type ForInit,
  hasLineBreak,
  type Node as AcornNode,
  type ParserConstructor,
  type ParserInternals,
  type ParserOptions,
  type Plugin,
  type WordTester,
} from "./acorn-internals";
import {
  attachComments,
  bindOnComment,
  type Comment,
  lastCommentEnd,
  onComment,
  skipComment,
} from "./comments";
import { js_parse_error, unexpected_eof } from "./errors";
import { extractIdentifiers } from "./extract-identifiers";
import { lineBreaksBefore, locate } from "./locator";
import { internName } from "./names";
import { dict, mapChildren } from "./nodes";
import { RESERVED_WORDS } from "./reserved-words";
import { hasName } from "./scope-names";
import { missingTypeScript } from "./support";
import type {
  BaseExpression,
  Expression,
  ModuleDeclaration,
  Node,
  Pattern,
  Program,
  Statement,
} from "./types/estree";
import type { TSTypeAnnotation } from "./types/typescript";

// Acorn's parentheses, which removeParens takes out before svelte's AST
// sees them. Here, not in nodes.ts, which the entries' types import: the
// published types can't carry a `declare module` of an internal file.
declare module "./types/estree" {
  interface ExpressionMap {
    ParenthesizedExpression: ParenthesizedExpression;
  }
}

interface ParenthesizedExpression extends BaseExpression {
  type: "ParenthesizedExpression";
  expression: Expression;
}

let sawParenthesized = false;

const SCOPE_TOP = 1;
const SCOPE_FUNCTION = 2;
const SCOPE_SIMPLE_CATCH = 32;
const SCOPE_CLASS_STATIC_BLOCK = 256;
const SCOPE_VAR = SCOPE_TOP | SCOPE_FUNCTION | SCOPE_CLASS_STATIC_BLOCK;
const BIND_LEXICAL = 2;
const BIND_FUNCTION = 3;
const BIND_SIMPLE_CATCH = 4;
const LINE_BREAK = /\r\n?|\n|\u2028|\u2029/;

const WORD_TESTERS = new Map<RegExp, WordTester>();

function wordTester(words: WordTester): WordTester {
  if (!(words instanceof RegExp)) return words;
  let tester = WORD_TESTERS.get(words);
  if (!tester) {
    const set = new Set(words.source.slice(4, -2).split("|"));
    tester = { test: (word) => set.has(word) };
    WORD_TESTERS.set(words, tester);
  }
  return tester;
}

export const declarations: Plugin = definePlugin(
  (Base) =>
    class extends Base {
      override declareName(name: string, bindingType: number, pos: number) {
        let redeclared = false;
        if (bindingType === BIND_LEXICAL) {
          const scope = this.currentScope();
          redeclared =
            hasName(scope.lexical, name) ||
            hasName(scope.functions, name) ||
            hasName(scope.var, name);
          scope.lexical.push(name);
          if (this.inModule && scope.flags & SCOPE_TOP) {
            delete this.undefinedExports[name];
          }
        } else if (bindingType === BIND_SIMPLE_CATCH) {
          this.currentScope().lexical.push(name);
        } else if (bindingType === BIND_FUNCTION) {
          const scope = this.currentScope();
          redeclared = this.treatFunctionsAsVar
            ? hasName(scope.lexical, name)
            : hasName(scope.lexical, name) || hasName(scope.var, name);
          scope.functions.push(name);
        } else {
          for (let i = this.scopeStack.length - 1; i >= 0; --i) {
            const scope = this.scopeStack[i];
            if (!scope) continue;
            if (
              (hasName(scope.lexical, name) &&
                !(
                  scope.flags & SCOPE_SIMPLE_CATCH && scope.lexical[0] === name
                )) ||
              (!this.treatFunctionsAsVarInScope(scope) &&
                hasName(scope.functions, name))
            ) {
              redeclared = true;
              break;
            }
            scope.var.push(name);
            if (this.inModule && scope.flags & SCOPE_TOP) {
              delete this.undefinedExports[name];
            }
            if (scope.flags & SCOPE_VAR) break;
          }
        }
        if (redeclared) {
          this.raiseRecoverable(
            pos,
            `Identifier '${name}' has already been declared`,
          );
        }
      }
    },
);

export const tweaks: Plugin = definePlugin((Base) => {
  const { keywordTypes, tokTypes } = Base.acorn;
  const keywordTokens = new Map(
    "break case catch continue debugger default do else finally for function if return switch throw try var while with null true false instanceof typeof void delete new in this const class extends export import super"
      .split(" ")
      .map((word) => [word, keywordTypes[word]] as const),
  );

  let initialContext: unknown;
  return class extends Base {
    constructor(options: ParserOptions, input: string, startPos?: number) {
      super(options, input, startPos);
      this.keywords = wordTester(this.keywords);
      this.reservedWords = wordTester(this.reservedWords);
      this.reservedWordsStrict = wordTester(this.reservedWordsStrict);
      this.reservedWordsStrictBind = wordTester(this.reservedWordsStrictBind);
      initialContext ??= this.context[0];
    }

    override reset(
      input: string,
      pos: number,
      startLocation: ParserOptions["startLocation"],
    ) {
      super.reset?.(input, pos, startLocation);
      this.input = input;
      this.containsEsc = false;
      this.pos = pos;
      if (startLocation) {
        this.lineStart = pos - startLocation.column;
        this.curLine = startLocation.line;
      } else {
        this.lineStart = input.lastIndexOf("\n", pos - 1) + 1;
        this.curLine = this.options.locations
          ? input.slice(0, this.lineStart).split(LINE_BREAK).length
          : 1;
      }
      this.type = tokTypes.eof;
      // eslint-disable-next-line typescript/consistent-type-assertions -- acorn's own reset sets null where its types say string
      this.value = null as unknown as string;
      this.start = this.end = pos;
      this.startLoc = this.endLoc = this.curPosition();
      // eslint-disable-next-line typescript/consistent-type-assertions -- acorn's own reset sets null where its types say Position
      this.lastTokEndLoc = this.lastTokStartLoc = null as unknown as Position;
      this.lastTokStart = this.lastTokEnd = pos;
      const context = this.context;
      if (context.length !== 1 || context[0] !== initialContext) {
        this.context = this.initialContext();
      }
      this.exprAllowed = true;
      this.strict = true;
      this.potentialArrowAt = -1;
      this.potentialArrowInForAwait = false;
      this.yieldPos = this.awaitPos = this.awaitIdentPos = 0;
      if (this.labels.length > 0) this.labels = [];
      for (const _ in this.undefinedExports) {
        this.undefinedExports = dict();
        break;
      }
      const scopes = this.scopeStack;
      const top = scopes[0];
      if (
        scopes.length !== 1 ||
        !top ||
        top.flags !== SCOPE_TOP ||
        top.var.length > 0 ||
        top.lexical.length > 0 ||
        top.functions.length > 0 ||
        top.tsTypes !== undefined ||
        top.tsExportOnly !== undefined ||
        top.tsEnums !== undefined
      ) {
        this.scopeStack = [];
        this.enterScope(SCOPE_TOP);
      }
      this.regexpState = null;
      if (this.privateNameStack.length > 0) this.privateNameStack = [];
      this.inTemplateElement = false;
    }

    override parseParenAndDistinguishExpression(
      canBeArrow: boolean,
      forInit: ForInit,
    ) {
      const node = super.parseParenAndDistinguishExpression(
        canBeArrow,
        forInit,
      );
      if (node.type === "ParenthesizedExpression") sawParenthesized = true;
      return node;
    }

    override checkUnreserved(ref: AcornNode) {
      if (RESERVED_WORDS.has(ref.name)) super.checkUnreserved(ref);
    }

    override canInsertSemicolon() {
      const type = this.type;
      return (
        type === tokTypes.eof ||
        type === tokTypes.braceR ||
        hasLineBreak(this.input, this.lastTokEnd, this.start)
      );
    }

    override checkLocalExport() {
      // Not checked, since svelte's acorn.js doesn't check that exported
      // names are declared.
    }

    override skipSpace() {
      const input = this.input;
      const locations = this.options.locations;
      let pos = this.pos;
      let code = input.charCodeAt(pos);
      for (;;) {
        if (code === 32 || code === 9) {
          code = input.charCodeAt(++pos);
        } else if (code === 10) {
          code = input.charCodeAt(++pos);
          if (locations) {
            this.curLine++;
            this.lineStart = pos;
          }
        } else break;
      }
      this.pos = pos;
      if (code === 47 || code < 33 || code >= 128) super.skipSpace();
    }

    override readWord1() {
      const input = this.input;
      const start = this.pos;
      let end = start;
      let code = input.charCodeAt(end);
      let hash = 0;
      while (
        (code >= 97 && code <= 122) ||
        (code >= 65 && code <= 90) ||
        (code >= 48 && code <= 57) ||
        code === 95 ||
        code === 36
      ) {
        hash = (Math.imul(hash, 31) + code) | 0;
        code = input.charCodeAt(++end);
      }
      if (code >= 128 || code === 92) return super.readWord1();
      this.containsEsc = false;
      this.pos = end;
      return internName(input, start, end, hash);
    }

    override readWord() {
      const word = this.readWord1();
      return this.finishToken(keywordTokens.get(word) ?? tokTypes.name, word);
    }
  };
});

const JSParser = extendParser(declarations, tweaks);

interface ParseContext {
  isTypeScript: boolean;
  typescript: ParserConstructor | undefined;
  loc: boolean;
  comments: boolean;
  lfOnly?: boolean;
  ambient?: boolean;
  root: { comments: Comment[] };
}

const REGEX_POSITION_SUFFIX = / \(\d+:\d+\)$/;

function estree<T extends Node>(node: AcornNode): T {
  // eslint-disable-next-line typescript/consistent-type-assertions -- the one place acorn's node becomes the ESTree type it is
  return node as unknown as T;
}

function isSyntaxErrorAt(
  error: unknown,
): error is SyntaxError & { pos: number } {
  return (
    error instanceof SyntaxError &&
    "pos" in error &&
    typeof error.pos === "number"
  );
}

function run(
  context: ParseContext,
  source: string,
  start: number,
  preserveParens: boolean,
  parse: (ParserClass: ParserConstructor, options: ParserOptions) => AcornNode,
  commentsBefore = context.root.comments.length,
): AcornNode {
  const comments = context.root.comments;
  bindOnComment(source, comments);
  const options: ParserOptions = {
    onComment: context.comments ? onComment : skipComment,
    sourceType: "module",
    ecmaVersion: 16,
    locations: context.loc,
    preserveParens,
  };
  if (context.lfOnly) options.startLocation = locate(start);
  const ParserClass = context.isTypeScript ? context.typescript : JSParser;
  if (!ParserClass) missingTypeScript();
  let node: AcornNode;
  try {
    node = parse(ParserClass, options);
  } catch (error) {
    if (!isSyntaxErrorAt(error)) throw error;
    js_parse_error(error.pos, error.message.replace(REGEX_POSITION_SUFFIX, ""));
  }
  if (comments.length > commentsBefore) {
    attachComments(estree(node), comments, start);
  }
  return node;
}

export function parseProgram(
  context: ParseContext,
  source: string,
  start = 0,
): Program {
  // The comments before `start` belong to the markup or to another
  // script, so `run` attaches only the ones from `start` on.
  return estree(
    run(
      context,
      source,
      start,
      false,
      (ParserClass, options) => {
        if (start > 0 && options.locations) {
          options.startLocation = locate(start);
        }
        if (context.ambient) options.ambient = true;
        const program = new ParserClass(options, source, start).parse();
        program.start = 0;
        return program;
      },
      0,
    ),
  );
}

function acornLocation(
  index: number,
  locations: boolean | undefined,
): { line: number; column: number } {
  if (!locations) return { line: 1, column: 0 };
  const { column } = locate(index);
  return { line: lineBreaksBefore(index - column) + 1, column };
}

export const acornExpressionParses = { count: 0 };

interface SpareParser {
  ParserClass: ParserConstructor;
  onComment: ParserOptions["onComment"];
  locations: ParserOptions["locations"];
  parser: ParserInternals;
}

let spare: SpareParser | undefined;

type Read = (parser: ParserInternals) => AcornNode;

const readExpression: Read = (parser) => parser.parseExpression();

function parseWithSpare(
  ParserClass: ParserConstructor,
  options: ParserOptions,
  source: string,
  index: number,
  read: Read,
): AcornNode {
  let entry = spare;
  spare = undefined;
  if (
    entry?.ParserClass === ParserClass &&
    entry.onComment === options.onComment &&
    entry.locations === options.locations &&
    entry.parser.reset
  ) {
    entry.parser.reset(source, index, options.startLocation);
  } else {
    entry = {
      ParserClass,
      onComment: options.onComment,
      locations: options.locations,
      parser: new ParserClass(options, source, index),
    };
  }
  const parser = entry.parser;
  parser.nextToken();
  const node = read(parser);
  parser.input = "";
  spare = entry;
  return node;
}

function parseMarkupAt(
  context: ParseContext,
  source: string,
  index: number,
  read: Read,
): AcornNode {
  acornExpressionParses.count += 1;
  sawParenthesized = false;
  return run(context, source, index, true, (ParserClass, options) => {
    options.startLocation ??= acornLocation(index, options.locations);
    try {
      return parseWithSpare(ParserClass, options, source, index, read);
    } catch (error) {
      // What runs to the end of the source is cut short, not wrong.
      if (isSyntaxErrorAt(error) && error.pos === source.length) {
        unexpected_eof(source.length);
      }
      throw error;
    }
  });
}

export function parseExpressionAt(
  context: ParseContext,
  source: string,
  index: number,
  keepParens = false,
  read: Read = readExpression,
): { node: Expression; end: number } {
  const node = estree<Expression>(parseMarkupAt(context, source, index, read));

  const end = Math.max(node.end, lastCommentEnd());

  return {
    node: sawParenthesized && !keepParens ? removeParens(node) : node,
    end,
  };
}

const readEachExpression: Read = (parser) => {
  parser.tsEach = true;
  try {
    return parser.parseExpression();
  } finally {
    parser.tsEach = false;
  }
};

// compat: in TypeScript, an `as` that doesn't start a type ends an
// `{#each}` block's expression, as in `{#each x as { y = z }}`.
export function parseEachExpressionAt(
  context: ParseContext,
  source: string,
  index: number,
): { node: Expression; end: number } {
  return parseExpressionAt(
    context,
    source,
    index,
    false,
    context.isTypeScript ? readEachExpression : readExpression,
  );
}

export function parsePatternAt(
  context: ParseContext,
  source: string,
  index: number,
): Pattern {
  const node = parseMarkupAt(context, source, index, (parser) => {
    const pattern = parser.parseBindingAtom();
    parser.checkLValPattern(pattern);
    checkBindings(parser, [pattern]);
    return pattern;
  });
  const pattern = estree<Pattern>(node);
  return sawParenthesized ? removeParens(pattern) : pattern;
}

export function parseTypeAnnotationAt(
  context: ParseContext,
  source: string,
  index: number,
): { typeAnnotation: TSTypeAnnotation["typeAnnotation"]; end: number } {
  const node = estree<TSTypeAnnotation>(
    parseMarkupAt(context, source, index, (parser) => {
      if (!parser.tsParseTypeAnnotation) missingTypeScript();
      return parser.tsParseTypeAnnotation();
    }),
  );
  return {
    typeAnnotation: sawParenthesized
      ? removeParens(node.typeAnnotation)
      : node.typeAnnotation,
    end: node.end,
  };
}

// Only the end: svelte keeps a snippet's type parameters as their text.
export function parseTypeParametersAt(
  context: ParseContext,
  source: string,
  index: number,
): number {
  return parseMarkupAt(context, source, index, (parser) => {
    if (!parser.tsParseTypeParameters) missingTypeScript();
    return parser.tsParseTypeParameters(true);
  }).end;
}

// Read as an arrow function's, so acorn checks duplicate names and
// defaults as it does for svelte.
export function parseParametersAt(
  context: ParseContext,
  source: string,
  index: number,
): { params: Pattern[]; end: number } {
  const node = parseMarkupAt(context, source, index, (parser) => {
    const { tokTypes } = JSParser.acorn;
    const node = parser.startNode();
    parser.expect(tokTypes.parenL);
    node.params = parser.parseBindingList(tokTypes.parenR, false, true);
    parser.checkYieldAwaitInDefaultParams();
    parser.checkParams(node, false);
    checkBindings(parser, node.params);
    return parser.finishNode(node, "ArrowFunctionExpression");
  });
  const params = node.params.map((param) => estree<Pattern>(param));
  return {
    params: sawParenthesized
      ? params.map((param) => removeParens(param))
      : params,
    end: node.end,
  };
}

// compat: the TypeScript parser takes `this` and an optional element in
// a destructuring pattern, which svelte rejects in the markup.
function checkBindings(parser: ParserInternals, patterns: AcornNode[]): void {
  for (const node of patterns) {
    const pattern = estree<Pattern>(node);
    const binding =
      pattern.type === "AssignmentPattern" ? pattern.left : pattern;
    for (const id of extractIdentifiers(binding)) {
      if (id.name === "this") {
        parser.raise(id.start, "Unexpected keyword 'this'");
      }
      if (id.optional && id !== binding) {
        parser.raise(id.start, "A binding element cannot be optional");
      }
    }
  }
}

export function parseStatementAt(
  context: ParseContext,
  source: string,
  index: number,
): Statement {
  return estree(
    run(context, source, index, false, (ParserClass, options) => {
      const parser = new ParserClass(options, source, index);
      try {
        parser.nextToken();
        return parser.parseStatement(null, true, dict());
      } catch (error) {
        if (isSyntaxErrorAt(error) && error.pos === source.length) {
          unexpected_eof(source.length);
        }
        throw error;
      }
    }),
  );
}

export function parseStatementsAt(
  context: ParseContext,
  source: string,
  find: (parseAt: (index: number) => number) => void,
): Array<Statement | ModuleDeclaration> {
  const program = run(context, source, 0, false, (ParserClass, options) => {
    const parser = new ParserClass(options, source, 0);
    const node = parser.startNode();
    const body: AcornNode[] = [];
    const exports: ExportedNames = dict();
    find((index) => {
      parser.pos = index;
      parser.context = parser.initialContext();
      parser.exprAllowed = true;
      parser.nextToken();
      const statement = parser.parseStatement(null, true, exports);
      body.push(statement);
      return statement.end;
    });
    node.body = body;
    return parser.finishNode(node, "Program");
  });
  return estree<Program>(program).body;
}

function removeParens<T extends Node>(node: T): T;
function removeParens(node: Node): Node {
  if (node.type !== "ParenthesizedExpression") {
    mapChildren(node, removeParens);
    return node;
  }
  const inner = removeParens(node.expression);
  // compat: svelte 5.59.2 keeps the comments on the parentheses, like
  // `/* a */` in `{/* a */ (value)}`, on the expression inside them.
  const { leadingComments, trailingComments } = node;
  if (leadingComments) {
    inner.leadingComments = [
      ...leadingComments,
      ...(inner.leadingComments ?? []),
    ];
  }
  if (trailingComments) {
    inner.trailingComments = [
      ...(inner.trailingComments ?? []),
      ...trailingComments,
    ];
  }
  return inner;
}
