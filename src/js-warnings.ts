// The warnings svelte's analyzer gives as it walks every node of the
// scripts and the markup: bidirectional_control_characters (Literal.js,
// TemplateElement.js, Text.js), perf_avoid_inline_class
// (NewExpression.js), perf_avoid_nested_class (ClassDeclaration.js), and
// legacy_code and unknown_code, which its utils/extract_svelte_ignore.js
// gives in runes mode for each `svelte-ignore` comment it reads, as often
// as it reads it. svelte is MIT licensed.

import { fuzzymatch } from "./a11y-fuzzymatch";
import { extractIdentifiers } from "./extract-identifiers";
import { isReference } from "./is-reference";
import { isTypeScript } from "./markup";
import { slotOf } from "./markup-walk";
import { fieldsOf, isNode, SvelteAstError } from "./nodes";
import type { Binding } from "./scope";
import {
  mayHaveScopeWarnings,
  needsMarkupWalk,
  needsScriptWalk,
  nonReactiveUpdates,
  type RuneKind,
  ScopeFacts,
  type ScopesInternal,
  storeRuneConflicts,
  unusedExports,
} from "./scope-warnings";
import {
  commentsBefore,
  ignoreCodes,
  isSvelteCode,
  renamedCode,
} from "./svelte-ignore";
import type {
  Identifier,
  NewExpression,
  VariableDeclarator,
} from "./types/estree";
import type { AST } from "./types/svelte-ast";
import { valueVisitorKeys, type VisitorKeys } from "./walk";
import { SVELTE_CODES } from "./warning-codes";

type Node = AST.SvelteNode;
type Siblings = Readonly<AST.Fragment["nodes"]>;
interface Span {
  start: number;
  end: number;
}
type Warn = (node: Span, code: string, message: string) => void;
type Section = "module" | "instance" | "template";

const NO_IGNORES: ReadonlySet<string> = new Set();
const link = (code: string) => `\nhttps://svelte.dev/e/${code}`;

// svelte's `regex_bidirectional_control_characters`.
const BIDI = /[\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069]+/;
const ALL_BIDI = new RegExp(BIDI, "g");
// A superset of the bidirectional control characters, which one range
// finds faster than two. Their JavaScript escapes and HTML character
// references follow.
const MAY_HAVE_BIDI = /[\u202a-\u2069]/;
const BIDI_ESCAPE = /\\u\{?0*20(?:2[a-e]|6[6-9])/i;
const BIDI_REFERENCE = /&#(?:x0*20(?:2[a-e]|6[6-9])|0*(?:823[4-8]|829[4-7]))/i;
const STARTS_WITH_NEWLINE = /^\r?\n/;
// After `class` at a word start: a class declaration or expression, and
// some text that isn't one, such as `class name` in prose. `class=`,
// `class:` and `{class}` don't match.
const CLASS_REST = /class(?:\s+[\w$]|\s*[{<]|\s*\/[*/])/y;
const BIDI_MESSAGE =
  "A bidirectional control character was detected in your code. These characters can be used to alter the visual direction of your code and could have unintended consequences";

// What svelte's remove_typescript_nodes.js drops, comments and all.
const TYPE_ONLY = new Set([
  "TSInterfaceDeclaration",
  "TSTypeAliasDeclaration",
  "TSDeclareFunction",
  "TSDeclareMethod",
  "TSModuleDeclaration",
  "TSEnumDeclaration",
  "TSAbstractMethodDefinition",
  "TSAbstractPropertyDefinition",
  "TSAbstractAccessorProperty",
]);
// What it replaces with its expression or parameter.
const TYPE_WRAPPERS: Readonly<Record<string, string>> = {
  TSAsExpression: "expression",
  TSSatisfiesExpression: "expression",
  TSNonNullExpression: "expression",
  TSTypeAssertion: "expression",
  TSInstantiationExpression: "expression",
  TSParameterProperty: "parameter",
};
// The kind each rune gives the bindings it declares, at first.
const RUNE_KINDS: Readonly<Record<string, RuneKind>> = {
  $state: "state",
  "$state.raw": "raw_state",
  "$state.deep": "state",
  $derived: "derived",
  "$derived.by": "derived",
  "$derived.deep": "derived",
  "$derived.deep.by": "derived",
  $props: "prop",
};
// The blocks whose fragments are scopes of their own.
const BLOCKS = new Set([
  "IfBlock",
  "EachBlock",
  "AwaitBlock",
  "KeyBlock",
  "SnippetBlock",
]);
const FUNCTIONS = new Set([
  "FunctionDeclaration",
  "FunctionExpression",
  "ArrowFunctionExpression",
]);

// A `{let}` tag's read of these takes a value that can change while the
// fragment stays: an `{#each}` item, unless it's its own key; a keyed
// `{#each}` block's index, unless that's the key; a snippet's parameter.
function changesInPlace(binding: Binding): boolean {
  const block = binding.declaration;
  if (binding.kind === "snippet-param") return true;
  if (block.type !== "EachBlock") return false;
  const { key, context, index } = block;
  if (binding.kind === "each") {
    return !(
      key?.type === "Identifier" &&
      context?.type === "Identifier" &&
      key.name === context.name
    );
  }
  return (
    binding.kind === "each-index" &&
    key !== undefined &&
    (key.type !== "Identifier" || key.name !== index)
  );
}

/** Whether svelte drops `node`, with its comments, before its analysis. */
function typeOnly(node: Node): boolean {
  if (TYPE_ONLY.has(node.type)) return true;
  const fields = fieldsOf(node);
  if (fields.declare === true) return true;
  switch (node.type) {
    case "MethodDefinition":
      return fields.abstract === true;
    case "ImportDeclaration":
      return (
        node.importKind === "type" ||
        (node.specifiers.length > 0 &&
          node.specifiers.every(
            (specifier) => fieldsOf(specifier).importKind === "type",
          ))
      );
    case "ExportNamedDeclaration":
      if (node.exportKind === "type") return true;
      if (node.declaration) return typeOnly(node.declaration);
      // `export {}` too.
      return node.specifiers.every(
        (specifier) => fieldsOf(specifier).exportKind === "type",
      );
    case "ExportDefaultDeclaration":
    case "ExportAllDeclaration":
    case "ExportSpecifier":
      return fields.exportKind === "type";
  }
  return false;
}

const keysByType = new Map<string, ReadonlySet<string>>();

/** The fields of a `type` node that hold values, not types. */
function fieldKeys(type: string): ReadonlySet<string> {
  let keys = keysByType.get(type);
  if (keys === undefined) {
    const byType: VisitorKeys = valueVisitorKeys;
    const list = byType[type];
    if (list === undefined)
      throw new SvelteAstError("SA_UNKNOWN_NODE", `unknown node type: ${type}`);
    keys = new Set(list);
    keysByType.set(type, keys);
  }
  return keys;
}

function mayHaveBidi(source: string): boolean {
  return (
    MAY_HAVE_BIDI.test(source) ||
    (source.includes("\\u") && BIDI_ESCAPE.test(source)) ||
    (source.includes("&#") && BIDI_REFERENCE.test(source))
  );
}

/** A `class` keyword, found faster than a regular expression would. */
function mayHaveClass(source: string): boolean {
  let index = source.indexOf("class");
  while (index !== -1) {
    const before = index === 0 ? 32 : source.charCodeAt(index - 1);
    if (!isWordCode(before)) {
      CLASS_REST.lastIndex = index;
      if (CLASS_REST.test(source)) return true;
    }
    index = source.indexOf("class", index + 5);
  }
  return false;
}

/** `\w` and `$`, as character codes. */
function isWordCode(code: number): boolean {
  const lower = code | 32;
  return (
    (lower >= 97 && lower <= 122) ||
    (code >= 48 && code <= 57) ||
    code === 95 ||
    code === 36
  );
}

interface JsWarningsOptions {
  runes: boolean;
  /** Whether the component compiles as a custom element. */
  customElement: boolean;
  scopes: () => ScopesInternal;
}

export function jsWarnings(
  ast: AST.Root,
  source: string,
  options: JsWarningsOptions,
  warn: Warn,
): void {
  const { runes } = options;
  const customElementProps =
    options.customElement && ast.options?.customElement?.props == null;
  const facts = mayHaveScopeWarnings(ast, source, runes, customElementProps)
    ? new ScopeFacts(options.scopes())
    : null;
  // Each other warning needs a bidirectional control character, a class
  // or, in runes mode, a `svelte-ignore` comment; most components
  // have none.
  const others =
    (runes && source.includes("svelte-ignore")) ||
    (!options.customElement && source.includes("$$slots")) ||
    mayHaveBidi(source) ||
    mayHaveClass(source);
  if (facts === null && !others) return;
  // svelte gives store_rune_conflict before its walk.
  if (facts !== null) storeRuneConflicts(ast, facts, warn);
  const scriptFacts =
    facts !== null &&
    needsScriptWalk(ast, source, runes, facts, customElementProps);
  const markupFacts = facts !== null && needsMarkupWalk(source, runes);
  if (others || scriptFacts || markupFacts) {
    const walker = new Walker(runes, isTypeScript(source), warn, facts);
    walker.customElementProps = customElementProps;
    walker.customElement = options.customElement;
    walker.run(ast, others, scriptFacts, markupFacts);
  }
  if (facts === null) return;
  if (runes) {
    facts.exportedNames(ast);
    facts.countLoops();
    nonReactiveUpdates(ast, facts, warn);
  } else {
    unusedExports(ast, facts, warn);
  }
}

class Walker {
  private section: Section = "module";
  private rootNodes: Siblings = [];
  // The `$$slots` seen, since a `$:` is walked twice.
  private readonly slots = new Set<Node>();
  // svelte's `scope.function_depth`.
  private depth = 0;

  private readonly runes: boolean;
  // svelte strips TypeScript only from a `lang="ts"` component.
  private readonly typescript: boolean;
  private readonly report: Warn;
  // What the scope warnings need, when the component may have one.
  private facts: ScopeFacts | null;
  /**
   * Whether a `$props()` declaration warns: a custom element
   * without `customElement.props`.
   */
  customElementProps = false;
  customElement = false;
  // svelte's `state.function_depth`.
  private functionDepth = 0;
  // svelte's `state.declaration_tag_function_depth`: in a `{let}` or
  // `{const}` tag, its scope's function depth; -1 elsewhere.
  private declarationTagDepth = -1;
  // The function depth of the scope each `{#each}` and `{#snippet}`
  // block declares its bindings in.
  private readonly blockDepths = new Map<Node, number>();
  // The nodes from the walk's root to the one it visits, with
  // TypeScript's wrappers left out.
  private readonly path: Node[] = [];
  // Whether the walk is in the first pass of a top-level `$:`.
  private reactive = false;

  constructor(
    runes: boolean,
    typescript: boolean,
    report: Warn,
    facts: ScopeFacts | null,
  ) {
    this.runes = runes;
    this.typescript = typescript;
    this.report = report;
    this.facts = facts;
  }

  /**
   * `others`: whether a warning that isn't a scope warning may come.
   * `scriptFacts` and `markupFacts`: whether a scope warning may come
   * from the walk of the scripts or of the markup.
   */
  run(
    ast: AST.Root,
    others: boolean,
    scriptFacts: boolean,
    markupFacts: boolean,
  ): void {
    this.rootNodes = ast.fragment.nodes;
    const facts = this.facts;
    if (ast.options) {
      const { nodes } = ast.fragment;
      const { start } = ast.options;
      const index = nodes.findIndex((node) => node.end === start);
      for (const comment of commentsBefore(nodes, index, start)) {
        this.codes(comment.data, comment.start + 4, NO_IGNORES);
      }
    }
    // svelte walks the module, the instance and the markup, with the
    // scopes' depths: the module's is 0, each one inside is 1 more.
    this.facts = scriptFacts ? facts : null;
    if (others || scriptFacts) {
      if (ast.module) this.walk("module", 0, ast.module.content);
      if (ast.instance) this.walk("instance", 1, ast.instance.content);
    }
    this.facts = markupFacts ? facts : null;
    if (others || markupFacts) this.walk("template", 2, ast.fragment);
    // svelte reads the comment before `<style>` after its walk, from the
    // comment's start rather than its text's.
    const comment = ast.css?.content.comment;
    if (comment) this.codes(comment.data, comment.start, NO_IGNORES);
  }

  private walk(section: Section, depth: number, node: Node): void {
    this.section = section;
    this.depth = depth;
    this.functionDepth = depth;
    this.visit(node, null, null, -1, NO_IGNORES);
  }

  private warn(
    ignores: ReadonlySet<string>,
    node: Span,
    code: string,
    message: string,
  ): void {
    if (!ignores.has(code)) this.report(node, code, message + link(code));
  }

  /**
   * The codes a comment ignores. In runes mode it warns of each code
   * that doesn't count, unless `ignores`, the codes around the comment,
   * hold `legacy_code` or `unknown_code`.
   */
  private codes(
    text: string,
    offset: number,
    ignores: ReadonlySet<string>,
  ): string[] {
    return ignoreCodes(text, this.runes, (code, at) => {
      const start = offset + at;
      const span = { start, end: start + code.length };
      const replacement = renamedCode(code);
      if (isSvelteCode(replacement)) {
        this.warn(
          ignores,
          span,
          "legacy_code",
          `\`${code}\` is no longer valid — please use \`${replacement}\` instead`,
        );
      } else {
        const suggestion = fuzzymatch(code, SVELTE_CODES);
        this.warn(
          ignores,
          span,
          "unknown_code",
          suggestion
            ? `\`${code}\` is not a recognised code (did you mean \`${suggestion}\`?)`
            : `\`${code}\` is not a recognised code`,
        );
      }
    });
  }

  /**
   * svelte's analyzer's `_` visitor, then its visitor for `node`.
   * `siblings` is the fragment `node` is in, as svelte groups a
   * component's children, and `index` its place there.
   */
  private visit(
    node: Node,
    parent: Node | null,
    siblings: Siblings | null,
    index: number,
    ignored: ReadonlySet<string>,
  ): void {
    const fields = fieldsOf(node);
    if (this.typescript && typeOnly(node)) return;
    const wrapped = TYPE_WRAPPERS[node.type];
    const inner = wrapped === undefined ? undefined : fields[wrapped];
    if (this.typescript && isNode(inner)) {
      this.visit(inner, parent, siblings, index, ignored);
      return;
    }

    const codes: string[] = [];
    if (siblings !== null && node.type !== "Comment" && node.type !== "Text") {
      const start =
        siblings === this.rootNodes ? siblings[index]?.start : undefined;
      for (const comment of commentsBefore(siblings, index - 1, start)) {
        codes.push(...this.codes(comment.data, comment.start + 4, ignored));
      }
    } else {
      const comments =
        "leadingComments" in node ? node.leadingComments : undefined;
      if (comments) {
        for (const comment of comments) {
          // A program's are the HTML comments before its `<script>`.
          const offset = comment.start + (node.type === "Program" ? 4 : 2);
          codes.push(...this.codes(comment.value, offset, ignored));
        }
      }
    }
    const ignores =
      codes.length > 0 ? new Set([...ignored, ...codes]) : ignored;
    this.path.push(node);
    this.visitNode(node, parent, siblings, ignores);
    this.path.pop();
  }

  /** `node` without TypeScript's wrappers, as svelte sees it. */
  private unwrap(node: Node): Node {
    if (!this.typescript) return node;
    let inner = node;
    for (;;) {
      const wrapped = TYPE_WRAPPERS[inner.type];
      const next = wrapped === undefined ? undefined : fieldsOf(inner)[wrapped];
      if (!isNode(next)) return inner;
      inner = next;
    }
  }

  /** Visits `node`'s children with `functionDepth` one more. */
  private deeper(node: Node, ignores: ReadonlySet<string>): void {
    this.functionDepth++;
    this.children(node, ignores);
    this.functionDepth--;
  }

  /** Visits `node`'s children in a scope of its own. */
  private scoped(node: Node, ignores: ReadonlySet<string>): void {
    this.depth++;
    this.children(node, ignores);
    this.depth--;
  }

  private visitNode(
    node: Node,
    parent: Node | null,
    siblings: Siblings | null,
    ignores: ReadonlySet<string>,
  ): void {
    switch (node.type) {
      case "Literal":
        if (typeof node.value === "string" && BIDI.test(node.value)) {
          this.warn(
            ignores,
            node,
            "bidirectional_control_characters",
            BIDI_MESSAGE,
          );
        }
        return;
      case "TemplateElement":
        if (BIDI.test(node.value.cooked ?? "")) {
          this.warn(
            ignores,
            node,
            "bidirectional_control_characters",
            BIDI_MESSAGE,
          );
        }
        return;
      case "Text":
        this.text(node, siblings, ignores);
        return;
      case "Identifier":
        if (
          node.name === "$$slots" &&
          !this.customElement &&
          !this.slots.has(node) &&
          (parent === null || isReference(node, parent))
        ) {
          this.slots.add(node);
          this.warn(
            ignores,
            node,
            "slots_deprecated",
            "`$$slots` is deprecated. Check whether the corresponding snippet prop was provided instead",
          );
        }
        if (this.facts !== null)
          this.identifier(this.facts, node, parent, ignores);
        return;
      case "ExportSpecifier":
        // In runes mode, `export { x }` in the instance makes `x` reassigned.
        if (
          this.facts !== null &&
          this.runes &&
          this.section === "instance" &&
          node.local.type === "Identifier"
        ) {
          const binding = this.facts.scopes.instance.get(node.local.name);
          if (binding !== null) this.facts.exported.add(binding);
        }
        return;
      case "ImportDeclaration":
      case "LetDirective":
        return;
      case "VariableDeclarator":
        if (this.facts !== null && this.runes) {
          this.declarator(this.facts, node, ignores);
          return;
        }
        break;
      case "CallExpression":
        if (this.facts !== null && this.runes) {
          const rune = this.facts.rune(node);
          // svelte reads these runes' arguments as in a function.
          if (
            rune === "$derived" ||
            rune === "$derived.deep" ||
            rune === "$inspect"
          ) {
            this.deeper(node, ignores);
            return;
          }
        }
        break;
      case "ForInStatement":
      case "ForOfStatement":
        if (this.facts !== null && node.left.type !== "VariableDeclaration") {
          for (const id of extractIdentifiers(node.left)) {
            const binding = this.facts.referenced(id);
            if (binding !== null) this.facts.looped.add(binding);
          }
        }
        break;
      case "FunctionDeclaration":
      case "FunctionExpression":
      case "ArrowFunctionExpression": {
        const outer = this.functionDepth;
        this.functionDepth = Math.max(this.depth, outer) + 1;
        this.children(node, ignores);
        this.functionDepth = outer;
        return;
      }
      case "ClassDeclaration":
        if (this.depth > (this.section === "module" ? 0 : 1)) {
          this.warn(
            ignores,
            node,
            "perf_avoid_nested_class",
            "Avoid declaring classes below the top level scope",
          );
        }
        break;
      case "NewExpression":
        if (this.facts !== null)
          this.componentCreation(this.facts, node, ignores);
        if (node.callee.type === "ClassExpression" && this.depth > 0) {
          this.warn(
            ignores,
            node,
            "perf_avoid_inline_class",
            "Avoid 'new class' — instead, declare the class at the top level scope",
          );
        }
        break;
      case "StaticBlock":
        this.scoped(node, ignores);
        return;
      case "BlockStatement":
        // A function's body is a scope of its own; other blocks share it.
        if (parent !== null && FUNCTIONS.has(parent.type)) {
          this.depth++;
          this.children(node, ignores);
          this.depth--;
          return;
        }
        break;
      case "LabeledStatement":
        if (node.label.name !== "$") break;
        // svelte walks a `$:` statement twice, in a scope of its own, and
        // finds its dependencies in the first walk.
        if (this.section === "instance" && parent?.type === "Program") {
          this.depth++;
          const outer = this.functionDepth;
          this.functionDepth = this.depth;
          this.reactive = true;
          this.children(node, ignores);
          this.reactive = false;
          this.functionDepth = outer;
          this.children(node, ignores);
          this.depth--;
          return;
        }
        if (this.facts !== null && !this.runes) {
          this.warn(
            ignores,
            node,
            "reactive_declaration_invalid_placement",
            "Reactive declarations only exist at the top level of the instance script",
          );
        }
        break;
      case "Fragment":
        // A block's fragment and the markup are scopes of their own; an
        // element's isn't.
        if (parent === null || BLOCKS.has(parent.type)) {
          this.depth++;
          this.fragment(node.nodes, ignores);
          this.depth--;
          return;
        }
        this.fragment(node.nodes, ignores);
        return;
      case "RegularElement":
        if (node.name === "textarea") {
          this.depth++;
          this.textarea(node, ignores);
          this.depth--;
          return;
        }
        this.scoped(node, ignores);
        return;
      case "SlotElement":
      case "SvelteFragment":
        this.scoped(node, ignores);
        return;
      case "IfBlock":
        this.child(node.test, node, ignores);
        this.child(node.consequent, node, ignores);
        this.child(node.alternate, node, ignores);
        return;
      case "EachBlock":
        this.child(node.expression, node, ignores);
        this.child(node.context, node, ignores);
        this.depth++;
        this.blockDepths.set(node, this.depth);
        this.fragment(node.body.nodes, ignores);
        this.child(node.key, node, ignores);
        this.depth--;
        this.child(node.fallback, node, ignores);
        return;
      case "AwaitBlock":
        this.child(node.expression, node, ignores);
        this.child(node.pending, node, ignores);
        this.child(node.value, node, ignores);
        this.child(node.then, node, ignores);
        this.child(node.error, node, ignores);
        this.child(node.catch, node, ignores);
        return;
      case "KeyBlock":
        this.child(node.expression, node, ignores);
        this.child(node.fragment, node, ignores);
        return;
      case "SnippetBlock":
        this.blockDepths.set(node, this.depth + 1);
        this.scoped(node, ignores);
        return;
      case "ConstTag": {
        const [declarator] = node.declaration.declarations;
        this.child(declarator.id, node, ignores);
        this.functionDepth++;
        this.child(declarator.init, node, ignores);
        this.functionDepth--;
        return;
      }
      case "DeclarationTag": {
        const outer = this.functionDepth;
        const outerTag = this.declarationTagDepth;
        this.functionDepth = this.depth;
        this.declarationTagDepth = this.depth;
        this.child(node.declaration, node, ignores);
        this.functionDepth = outer;
        this.declarationTagDepth = outerTag;
        return;
      }
      case "RenderTag": {
        const call =
          node.expression.type === "ChainExpression"
            ? node.expression.expression
            : node.expression;
        this.child(call.callee, node, ignores);
        for (const argument of call.arguments) {
          this.child(argument, node, ignores);
        }
        return;
      }
      case "SvelteElement":
        this.child(node.tag, node, ignores);
        this.depth++;
        for (const attribute of node.attributes) {
          this.child(attribute, node, ignores);
        }
        this.child(node.fragment, node, ignores);
        this.depth--;
        return;
      case "SvelteComponent":
        this.child(node.expression, node, ignores);
        this.component(node, ignores);
        return;
      case "Component":
      case "SvelteSelf":
        this.component(node, ignores);
        return;
    }
    this.children(node, ignores);
  }

  private child(
    node: Node | null | undefined,
    parent: Node,
    ignores: ReadonlySet<string>,
  ): void {
    if (node) this.visit(node, parent, null, -1, ignores);
  }

  /**
   * Visits `node`'s children as zimmerframe does, in the order of the
   * node's own fields.
   */
  private children(node: Node, ignores: ReadonlySet<string>): void {
    const fields = fieldsOf(node);
    const keys = fieldKeys(node.type);
    for (const key in fields) {
      if (!keys.has(key)) continue;
      const value = fields[key];
      if (Array.isArray(value)) {
        for (const child of value) {
          if (isNode(child)) this.visit(child, node, null, -1, ignores);
        }
      } else if (isNode(value)) {
        this.visit(value, node, null, -1, ignores);
      }
    }
  }

  private fragment(nodes: Siblings, ignores: ReadonlySet<string>): void {
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      if (node) this.visit(node, null, nodes, i, ignores);
    }
  }

  /** svelte's `visit_component`: its attributes, then each slot's children. */
  private component(
    node: AST.Component | AST.SvelteComponent | AST.SvelteSelf,
    ignores: ReadonlySet<string>,
  ): void {
    for (const attribute of node.attributes) {
      this.child(attribute, node, ignores);
    }
    let comments: AST.Fragment["nodes"] = [];
    const slots = new Map<string, AST.Fragment["nodes"]>();
    for (const child of node.fragment.nodes) {
      if (child.type === "Comment") {
        comments.push(child);
        continue;
      }
      if (child.type === "Text" && child.data.trim() === "") {
        const nodes = slots.get("default");
        if (nodes === undefined) slots.set("default", [child]);
        else nodes.push(child);
        continue;
      }
      const slot = slotOf(child) ?? "default";
      const nodes = slots.get(slot);
      if (nodes === undefined) slots.set(slot, [...comments, child]);
      else nodes.push(...comments, child);
      comments = [];
    }
    // Each slot is a scope of its own, but the default one of a
    // component that's itself in a slot.
    const inSlot = slotOf(node) !== null;
    for (const [slot, nodes] of slots) {
      const scoped = slot !== "default" || !inSlot;
      if (scoped) this.depth++;
      this.fragment(nodes, ignores);
      if (scoped) this.depth--;
    }
  }

  /**
   * svelte's `Identifier` visitor: state_referenced_locally in runes
   * mode, reactive_declaration_module_script_dependency in legacy mode.
   */
  private identifier(
    facts: ScopeFacts,
    node: Identifier,
    parent: Node | null,
    ignores: ReadonlySet<string>,
  ): void {
    facts.ignores.set(node, ignores);
    // Its reference, if it's one: the scopes see past TypeScript's wrappers.
    const binding = facts.referenced(node);
    if (binding === null || binding.node === node) return;
    if (
      !this.runes &&
      this.reactive &&
      binding.scope === facts.scopes.module &&
      facts.reassigned(binding)
    ) {
      this.warn(
        ignores,
        node,
        "reactive_declaration_module_script_dependency",
        "Reassignments of module-level declarations will not cause reactive statements to update",
      );
    }
    const kind = facts.kinds.get(binding);
    const depth =
      facts.depths.get(binding) ?? this.blockDepths.get(binding.declaration);
    // A `{let}` or `{const}` tag runs once, so its reads that aren't
    // in a closure take the first value of what's around it, in legacy
    // mode too.
    const tagRead =
      this.declarationTagDepth !== -1 &&
      this.functionDepth === this.declarationTagDepth &&
      depth !== undefined &&
      depth <= this.declarationTagDepth;
    if (
      depth === undefined ||
      (depth !== this.functionDepth && !tagRead) ||
      (kind === undefined
        ? !tagRead || !changesInPlace(binding)
        : kind === "state" && !facts.stateIsStatic(binding)) ||
      parent?.type === "UpdateExpression" ||
      this.isAssigned(node)
    ) {
      return;
    }
    this.warn(
      ignores,
      node,
      "state_referenced_locally",
      `This reference only captures the initial value of \`${node.name}\`. Did you mean to reference it inside a ${this.capture()} instead?`,
    );
  }

  /** Whether the visited identifier is an assignment's target. */
  private isAssigned(node: Identifier): boolean {
    return this.path.some(
      (ancestor, i) =>
        ancestor.type === "AssignmentExpression" &&
        this.unwrap(ancestor.left) === this.path[i + 1] &&
        extractIdentifiers(ancestor.left).includes(node),
    );
  }

  /**
   * What would keep the reference up to date: `$derived(...)` for one in
   * a variable's initializer, outside a function; a closure otherwise.
   */
  private capture(): string {
    for (let i = this.path.length - 2; i >= 0; i--) {
      const node = this.path[i];
      if (!node || FUNCTIONS.has(node.type)) break;
      if (
        node.type === "VariableDeclarator" &&
        node.init &&
        this.unwrap(node.init) === this.path[i + 1]
      ) {
        return "`$derived(...)`";
      }
    }
    return "closure";
  }

  /** svelte's `VariableDeclarator` visitor in runes mode. */
  private declarator(
    facts: ScopeFacts,
    node: VariableDeclarator,
    ignores: ReadonlySet<string>,
  ): void {
    const rune = facts.rune(node.init);
    const kind = rune === null ? undefined : RUNE_KINDS[rune];
    if (kind !== undefined) {
      for (const id of extractIdentifiers(node.id)) {
        const binding = facts.scopes.bindingOf(id);
        if (binding === null) continue;
        facts.kinds.set(binding, kind);
        facts.depths.set(binding, this.depth);
      }
    }
    if (rune === "$props") this.props(facts, node.id, ignores);
    if (rune === "$props" || kind === "derived") {
      // svelte reads a prop's fallback, and a `$derived` pattern's
      // defaults and keys, as in a function.
      this.functionDepth++;
      this.child(node.id, node, ignores);
      this.functionDepth--;
      this.child(node.init, node, ignores);
      return;
    }
    this.children(node, ignores);
  }

  /**
   * The kinds and first values of `$props()`'s bindings,
   * and custom_element_props_identifier.
   */
  private props(
    facts: ScopeFacts,
    id: VariableDeclarator["id"],
    ignores: ReadonlySet<string>,
  ): void {
    let rest: Span | null = null;
    if (id.type === "Identifier") {
      const binding = facts.scopes.bindingOf(id);
      if (binding !== null) {
        facts.kinds.set(binding, "rest_prop");
        facts.initials.set(binding, null);
      }
      rest = id;
    } else if (id.type === "ObjectPattern") {
      for (const property of id.properties) {
        if (property.type === "RestElement") {
          rest ??= property;
          for (const name of extractIdentifiers(property.argument)) {
            const binding = facts.scopes.bindingOf(name);
            if (binding !== null) facts.kinds.set(binding, "rest_prop");
          }
          continue;
        }
        const value =
          property.value.type === "AssignmentPattern"
            ? property.value.left
            : property.value;
        if (value.type !== "Identifier") continue;
        const binding = facts.scopes.bindingOf(value);
        if (binding === null) continue;
        const initial =
          property.value.type === "AssignmentPattern"
            ? property.value.right
            : null;
        if (
          initial?.type === "CallExpression" &&
          initial.callee.type === "Identifier" &&
          initial.callee.name === "$bindable"
        ) {
          const [first] = initial.arguments;
          facts.initials.set(binding, first ?? null);
          facts.kinds.set(binding, "bindable_prop");
        } else {
          facts.initials.set(binding, initial);
        }
      }
    }
    if (this.customElementProps && rest !== null) {
      this.warn(
        ignores,
        rest,
        "custom_element_props_identifier",
        "Using a rest element or a non-destructured declaration with `$props()` means that Svelte can't infer what properties to expose when creating a custom element. Consider destructuring all the props or explicitly specifying the `customElement.props` option.",
      );
    }
  }

  /**
   * legacy_component_creation: `new App({ target })` of a `.svelte` file's
   * default export.
   */
  private componentCreation(
    facts: ScopeFacts,
    node: NewExpression,
    ignores: ReadonlySet<string>,
  ): void {
    const callee = this.unwrap(node.callee);
    if (callee.type !== "Identifier" || node.arguments.length !== 1) return;
    const [argument] = node.arguments;
    if (!argument) return;
    const options = this.unwrap(argument);
    if (
      options.type !== "ObjectExpression" ||
      !options.properties.some(
        (p) =>
          p.type === "Property" &&
          p.key.type === "Identifier" &&
          p.key.name === "target",
      )
    ) {
      return;
    }
    const binding = facts.referenced(callee);
    const declaration = binding?.initial;
    if (
      binding?.kind === "import" &&
      declaration?.type === "ImportDeclaration" &&
      String(declaration.source.value).endsWith(".svelte") &&
      declaration.specifiers.some(
        (s) =>
          s.type === "ImportDefaultSpecifier" && s.local.name === binding.name,
      )
    ) {
      this.warn(
        ignores,
        node,
        "legacy_component_creation",
        "Svelte 5 components are no longer classes. Instantiate them using `mount` or `hydrate` (imported from 'svelte') instead.",
      );
    }
  }

  /**
   * svelte moves a `<textarea>`'s children into a `value` attribute,
   * unless they're one text, and strips the first one's leading newline.
   */
  private textarea(
    node: AST.RegularElement,
    ignores: ReadonlySet<string>,
  ): void {
    const { nodes } = node.fragment;
    if (
      nodes.length === 0 ||
      (nodes.length === 1 && nodes[0]?.type === "Text")
    ) {
      this.children(node, ignores);
      return;
    }
    for (const attribute of node.attributes) {
      this.child(attribute, node, ignores);
    }
    for (const child of nodes) {
      if (child === nodes[0] && child.type === "Text") {
        const data = child.data.replace(STARTS_WITH_NEWLINE, "");
        this.text(child, null, ignores, data);
      } else {
        this.visit(child, node, null, -1, ignores);
      }
    }
  }

  /** svelte's `Text` visitor. */
  private text(
    node: AST.Text,
    siblings: Siblings | null,
    ignores: ReadonlySet<string>,
    data = node.data,
  ): void {
    if (!BIDI.test(data)) return;
    for (const match of data.matchAll(ALL_BIDI)) {
      let ignored = false;
      if (siblings !== null) {
        for (const sibling of siblings) {
          if (sibling === node) break;
          if (sibling.type === "Comment" && !ignored) {
            ignored = this.codes(
              sibling.data,
              sibling.start + 4,
              ignores,
            ).includes("bidirectional_control_characters");
          }
        }
      }
      if (!ignored) {
        const start = match.index + node.start;
        this.warn(
          ignores,
          { start, end: start + match[0].length },
          "bidirectional_control_characters",
          BIDI_MESSAGE,
        );
      }
    }
  }
}
