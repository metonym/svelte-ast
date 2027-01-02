import type { MarkupHooks } from "./markup-walk";
import { SvelteAstError } from "./nodes";
// A port of svelte's check for unused CSS selectors: its CSS analysis
// (phases/2-analyze/css/css-analyze.js), pruning (css-prune.js), warning
// (css-warn.js) and their helpers (css/utils.js), with the element paths
// and snippet links its template analysis records (phases/2-analyze/
// visitors/RegularElement.js, RenderTag.js, shared/component.js). The
// metadata svelte writes onto the AST lives in maps here, so the AST is
// never changed. svelte is MIT licensed.
import type { Binding, Scopes } from "./scope";
import { skipTypeWrappers } from "./skip-type-wrappers";
import { ignoreCodes } from "./svelte-ignore";
import type { Expression, Identifier } from "./types/estree";
import type { AST } from "./types/svelte-ast";
import { forEachChild, markupVisitorKeys } from "./walk";

type CssNode = AST.CSS.Node;
type Rule = AST.CSS.Rule;
type ComplexSelector = AST.CSS.ComplexSelector;
type RelativeSelector = AST.CSS.RelativeSelector;
type SimpleSelector = AST.CSS.SimpleSelector;
type SelectorList = AST.CSS.SelectorList;

type Element = AST.RegularElement | AST.SvelteElement;
type ComponentLike = AST.Component | AST.SvelteComponent | AST.SvelteSelf;
type Renderer = AST.RenderTag | ComponentLike;
// svelte-ast's node union, so a check of `type` narrows it.
type Node = AST.SvelteNode;

/** What svelte keeps on a `RelativeSelector`'s `metadata`, but `scoped`. */
interface RelativeMeta {
  isGlobal: boolean;
  isGlobalLike: boolean;
}
/** What svelte keeps on a `ComplexSelector`'s `metadata`, but `scoped`. */
interface ComplexMeta {
  used: boolean;
  rule: Rule | null;
}
/** What svelte keeps on a `Rule`'s `metadata`, but the `has_*` flags. */
interface RuleMeta {
  parentRule: Rule | null;
  isGlobalBlock: boolean;
}

const NODE_PROBABLY_EXISTS = 0;
const NODE_DEFINITELY_EXISTS = 1;
const FORWARD = 0;
const BACKWARD = 1;
type Direction = typeof FORWARD | typeof BACKWARD;
type Existence = typeof NODE_PROBABLY_EXISTS | typeof NODE_DEFINITELY_EXISTS;

const CSS_BROWSER_PREFIX = /^-((webkit)|(moz)|(o)|(ms))-/;
const BACKSLASH_AND_FOLLOWING = /\\(.)/g;
const STARTS_WITH_WHITESPACE = /^\s/;
const ENDS_WITH_WHITESPACE = /\s$/;
const WHITESPACE = /\s/;

const WHITELIST_ATTRIBUTE_SELECTOR: ReadonlyMap<string, readonly string[]> =
  new Map([
    ["details", ["open"]],
    ["dialog", ["open"]],
  ]);

const CASE_INSENSITIVE_ATTRIBUTES: ReadonlySet<string> = new Set([
  "accept-charset",
  "autocapitalize",
  "autocomplete",
  "behavior",
  "charset",
  "crossorigin",
  "decoding",
  "dir",
  "direction",
  "draggable",
  "enctype",
  "enterkeyhint",
  "fetchpriority",
  "formenctype",
  "formmethod",
  "formtarget",
  "hidden",
  "http-equiv",
  "inputmode",
  "kind",
  "loading",
  "method",
  "preload",
  "referrerpolicy",
  "rel",
  "rev",
  "role",
  "rules",
  "scope",
  "shape",
  "spellcheck",
  "target",
  "translate",
  "type",
  "valign",
  "wrap",
]);

const VIEW_TRANSITION_PSEUDO_ELEMENTS: ReadonlySet<string> = new Set([
  "view-transition",
  "view-transition-group",
  "view-transition-old",
  "view-transition-new",
  "view-transition-image-pair",
]);

const DESCENDANT_COMBINATOR: AST.CSS.Combinator = {
  type: "Combinator",
  name: " ",
  start: -1,
  end: -1,
};

const NESTING_SELECTOR: RelativeSelector = {
  type: "RelativeSelector",
  start: -1,
  end: -1,
  combinator: null,
  selectors: [{ type: "NestingSelector", name: "&", start: -1, end: -1 }],
};

const ANY_SELECTOR: RelativeSelector = {
  type: "RelativeSelector",
  start: -1,
  end: -1,
  combinator: null,
  selectors: [{ type: "TypeSelector", name: "*", start: -1, end: -1 }],
};

/** A value `gatherPossibleValues` can't know. */
const UNKNOWN = {};

/** The children of a CSS node, in the order svelte's walks visit them. */
function cssChildren(node: CssNode): readonly CssNode[] {
  switch (node.type) {
    case "StyleSheet":
    case "SelectorList":
    case "ComplexSelector":
    case "Block":
      return node.children;
    case "Rule":
      return [node.prelude, node.block];
    case "Atrule":
      return node.block ? [node.block] : [];
    case "RelativeSelector":
      return node.combinator
        ? [node.combinator, ...node.selectors]
        : node.selectors;
    case "PseudoClassSelector":
    case "PseudoElementSelector":
      return node.args ? [node.args] : [];
    default:
      return [];
  }
}

function isKeyframes(node: AST.CSS.Atrule): boolean {
  const name = node.name.toLowerCase();
  return name.replace(CSS_BROWSER_PREFIX, "") === "keyframes";
}

function isGlobalBlockSelector(selector: SimpleSelector): boolean {
  return (
    selector.type === "PseudoClassSelector" &&
    selector.name === "global" &&
    selector.args === null
  );
}

function isUnscopedPseudoClass(selector: SimpleSelector): boolean {
  return (
    selector.type === "PseudoClassSelector" &&
    // These make the selector scoped
    ((selector.name !== "has" &&
      selector.name !== "is" &&
      selector.name !== "where" &&
      // :not is unscoped, unless it holds more than one selector, such
      // as :not(.x .y)
      (selector.name !== "not" ||
        selector.args === null ||
        selector.args.children.every((c) => c.children.length === 1))) ||
      // selectors with has/is/where/not can also be global if all their
      // children are global
      selector.args === null ||
      selector.args.children.every((c) =>
        c.children.every((r) => isGlobalRelative(r)),
      ))
  );
}

/** svelte's `is_global` from css/utils.js. */
function isGlobalRelative(relative: RelativeSelector): boolean {
  const first = relative.selectors[0];
  if (!first) return false;
  return (
    first.type === "PseudoClassSelector" &&
    first.name === "global" &&
    (first.args === null ||
      // :global(button).x is still scoped because of the .x
      relative.selectors.every(
        (selector) =>
          isUnscopedPseudoClass(selector) ||
          selector.type === "PseudoElementSelector",
      ))
  );
}

function getAttributeExpression(
  attribute: AST.Attribute,
): Expression | undefined {
  const { value } = attribute;
  if (value === true) return;
  if (!Array.isArray(value)) return skipTypeWrappers(value.expression);
  if (value.length === 1 && value[0]?.type === "ExpressionTag")
    return skipTypeWrappers(value[0].expression);
}

function unwrapOptional(expression: Expression): Expression {
  const node = skipTypeWrappers(expression);
  return node.type === "ChainExpression"
    ? skipTypeWrappers(node.expression)
    : node;
}

/** svelte's `is_resolved_snippet`, on svelte-ast's bindings. */
function isResolvedSnippet(binding: Binding | null): boolean {
  return (
    !binding ||
    binding.kind === "import" ||
    binding.prop !== null ||
    binding.rune === "$props" ||
    binding.initial?.type === "SnippetBlock"
  );
}

type CssWarn = (
  node: AST.CSS.ComplexSelector,
  code: string,
  message: string,
) => void;

/**
 * The selectors in a component's `<style>` that svelte's compiler warns
 * match nothing in the markup, as svelte's `css_unused_selector` warnings:
 * hooks that collect the markup during a walk another check runs, and
 * `finish`, which warns after it. Undefined when the component has no
 * rules to check.
 */
export function unusedSelectors(
  ast: AST.Root,
  runes: boolean,
  scopes: () => Scopes,
): { hooks: MarkupHooks; finish: (warn: CssWarn) => void } | undefined {
  const stylesheet = ast.css;
  if (!stylesheet || stylesheet.children.length === 0) return undefined;
  const { comment } = stylesheet.content;
  if (
    comment &&
    ignoreCodes(comment.data, runes).includes("css_unused_selector")
  ) {
    return undefined;
  }
  const unused = new UnusedSelectors(stylesheet, scopes);
  return { hooks: unused.hooks(), finish: (warn) => unused.finish(warn) };
}

class UnusedSelectors {
  private readonly stylesheet: AST.CSS.StyleSheet;
  private readonly scopes: () => Scopes;

  // The template's metadata.
  private readonly elements: Element[] = [];
  private readonly paths = new Map<Node, readonly Node[]>();
  private readonly snippetsOf = new Map<Renderer, Set<AST.SnippetBlock>>();
  private readonly sitesOf = new Map<AST.SnippetBlock, Set<Renderer>>();
  // Collected as the walk goes, then linked in `finish`.
  private readonly allSnippets = new Set<AST.SnippetBlock>();
  private readonly renderers = new Map<Renderer, boolean>();
  // How many `<svelte:head>`s the walk is in, since their elements
  // aren't scoped.
  private heads = 0;

  // The stylesheet's metadata.
  private readonly relatives = new Map<RelativeSelector, RelativeMeta>();
  private readonly complexes = new Map<ComplexSelector, ComplexMeta>();
  private readonly rules = new Map<Rule, RuleMeta>();

  constructor(stylesheet: AST.CSS.StyleSheet, scopes: () => Scopes) {
    this.stylesheet = stylesheet;
    this.scopes = scopes;
    this.relatives.set(NESTING_SELECTOR, {
      isGlobal: false,
      isGlobalLike: false,
    });
    this.relatives.set(ANY_SELECTOR, { isGlobal: false, isGlobalLike: false });
  }

  finish(warn: CssWarn): void {
    this.linkSnippets();
    this.analyzeCss(this.stylesheet, null);
    this.prune(this.stylesheet);
    this.warnUnused(this.stylesheet, [], warn);
  }

  // --- metadata ---

  private relative(node: RelativeSelector): RelativeMeta {
    let meta = this.relatives.get(node);
    if (!meta) {
      meta = { isGlobal: false, isGlobalLike: false };
      this.relatives.set(node, meta);
    }
    return meta;
  }

  private complex(node: ComplexSelector): ComplexMeta {
    let meta = this.complexes.get(node);
    if (!meta) {
      meta = { used: false, rule: null };
      this.complexes.set(node, meta);
    }
    return meta;
  }

  private rule(node: Rule): RuleMeta {
    let meta = this.rules.get(node);
    if (!meta) {
      meta = { parentRule: null, isGlobalBlock: false };
      this.rules.set(node, meta);
    }
    return meta;
  }

  /**
   * A copy of `node` with `fields`, which shares its metadata, as svelte's
   * spread copies do.
   */
  private copyRelative(
    node: RelativeSelector,
    fields: Partial<RelativeSelector>,
  ): RelativeSelector {
    const copy = { ...node, ...fields };
    this.relatives.set(copy, this.relative(node));
    return copy;
  }

  private markUsedDeep(node: CssNode): void {
    if (node.type === "ComplexSelector") this.complex(node).used = true;
    for (const child of cssChildren(node)) this.markUsedDeep(child);
  }

  /**
   * Marks the outermost complex selectors in `node` used, as a walk that
   * doesn't go into them.
   */
  private markUsedShallow(node: CssNode): void {
    if (node.type === "ComplexSelector") {
      this.complex(node).used = true;
      return;
    }
    for (const child of cssChildren(node)) this.markUsedShallow(child);
  }

  // --- the template ---

  private bindingOf(identifier: Identifier): Binding | null {
    return this.scopes().bindingOf(identifier);
  }

  hooks(): MarkupHooks {
    return {
      enter: (node, trail) => {
        // eslint-disable-next-line typescript/switch-exhaustiveness-check -- only these nodes carry what the CSS check reads
        switch (node.type) {
          case "RegularElement":
          case "SvelteElement":
            this.paths.set(node, trail.slice());
            if (this.heads === 0) this.elements.push(node);
            break;
          case "SnippetBlock":
            this.allSnippets.add(node);
            break;
          case "RenderTag":
            this.paths.set(node, trail.slice());
            this.renderers.set(node, this.linkRenderTag(node));
            break;
          case "Component":
          case "SvelteComponent":
          case "SvelteSelf":
            this.paths.set(node, trail.slice());
            this.renderers.set(node, this.linkComponent(node));
            break;
          case "SvelteHead":
            this.heads++;
            break;
        }
      },
      leave: (node) => {
        if (node.type === "SvelteHead") this.heads--;
      },
    };
  }

  private linkSnippets(): void {
    for (const [node, resolved] of this.renderers) {
      // A renderer that can't be resolved could render any snippet.
      if (!resolved) this.snippetsOf.set(node, this.allSnippets);
      for (const snippet of this.snippets(node)) {
        let sites = this.sitesOf.get(snippet);
        if (!sites) {
          sites = new Set();
          this.sitesOf.set(snippet, sites);
        }
        sites.add(node);
      }
    }
  }

  private snippets(node: Renderer): ReadonlySet<AST.SnippetBlock> {
    return this.snippetsOf.get(node) ?? new Set();
  }

  private addSnippet(node: Renderer, snippet: AST.SnippetBlock): void {
    let snippets = this.snippetsOf.get(node);
    if (!snippets) {
      snippets = new Set();
      this.snippetsOf.set(node, snippets);
    }
    snippets.add(snippet);
  }

  /**
   * Links a render tag to the snippet it renders; whether that's all it
   * can render.
   */
  private linkRenderTag(node: AST.RenderTag): boolean {
    const call = unwrapOptional(node.expression);
    if (call.type !== "CallExpression") return false;
    const callee = skipTypeWrappers(call.callee);
    const binding =
      callee.type === "Identifier" ? this.bindingOf(callee) : null;
    if (binding?.initial?.type === "SnippetBlock") {
      this.addSnippet(node, binding.initial);
    }
    return callee.type === "Identifier" && isResolvedSnippet(binding);
  }

  /**
   * Links a component to the snippets it's given; whether those are all it
   * can render.
   */
  private linkComponent(node: ComponentLike): boolean {
    let resolved = true;
    for (const attribute of node.attributes) {
      if (
        attribute.type === "SpreadAttribute" ||
        attribute.type === "BindDirective"
      ) {
        resolved = false;
        continue;
      }
      if (attribute.type !== "Attribute") continue;
      const expression = getAttributeExpression(attribute);
      if (!expression) continue;
      if (expression.type === "Identifier") {
        const binding = this.bindingOf(expression);
        resolved &&= isResolvedSnippet(binding);
        if (binding?.initial?.type === "SnippetBlock") {
          this.addSnippet(node, binding.initial);
        }
      } else if (expression.type !== "Literal") {
        resolved = false;
      }
    }
    if (resolved) {
      for (const child of node.fragment.nodes) {
        if (child.type === "SnippetBlock") this.addSnippet(node, child);
      }
    }
    return resolved;
  }

  private pathOf(node: Node): readonly Node[] {
    return this.paths.get(node) ?? [];
  }

  // --- css-analyze.js ---

  private analyzeCss(node: CssNode, rule: Rule | null): void {
    switch (node.type) {
      case "Rule":
        this.analyzeRule(node, rule);
        return;
      case "ComplexSelector": {
        for (const child of node.children) this.analyzeCss(child, rule);
        const meta = this.complex(node);
        meta.rule = rule;
        const isGlobal = node.children.every((child) => {
          const relative = this.relative(child);
          return relative.isGlobal || relative.isGlobalLike;
        });
        meta.used ||= isGlobal;
        const parentRule = rule && this.rule(rule).parentRule;
        if (
          parentRule &&
          node.children[0]?.selectors[0]?.type === "NestingSelector"
        ) {
          const first = node.children[0]?.selectors[1];
          const noNestingScope =
            first?.type !== "PseudoClassSelector" ||
            isUnscopedPseudoClass(first);
          const parentIsGlobal = parentRule.prelude.children.some(
            (child) =>
              child.children.length === 1 &&
              child.children[0] !== undefined &&
              this.relative(child.children[0]).isGlobal,
          );
          // `&:hover` in `:global(.foo) { &:hover { … } }` is used
          if (noNestingScope && parentIsGlobal) meta.used = true;
        }
        return;
      }
      case "RelativeSelector": {
        const meta = this.relative(node);
        meta.isGlobal = node.selectors.length > 0 && isGlobalRelative(node);
        if (
          node.selectors.length > 0 &&
          node.selectors.every(
            (selector) =>
              selector.type === "PseudoClassSelector" ||
              selector.type === "PseudoElementSelector",
          )
        ) {
          const first = node.selectors[0];
          meta.isGlobalLike ||=
            (first?.type === "PseudoClassSelector" && first.name === "host") ||
            (first?.type === "PseudoElementSelector" &&
              VIEW_TRANSITION_PSEUDO_ELEMENTS.has(first.name));
        }
        meta.isGlobalLike ||=
          node.selectors.some(
            (child) =>
              child.type === "PseudoClassSelector" && child.name === "root",
          ) &&
          // :root.y:has(.x) isn't global: .x in :has(…) is scoped
          !node.selectors.some(
            (child) =>
              child.type === "PseudoClassSelector" && child.name === "has",
          );
        if (meta.isGlobalLike || meta.isGlobal) {
          // So that selectors like `:root:not(.x)` aren't unused
          for (const child of node.selectors) this.markUsedDeep(child);
        }
        for (const child of node.selectors) this.analyzeCss(child, rule);
        return;
      }
      case "PseudoElementSelector":
        return;
      default:
        for (const child of cssChildren(node)) this.analyzeCss(child, rule);
    }
  }

  private analyzeRule(node: Rule, parentRule: Rule | null): void {
    const meta = this.rule(node);
    meta.parentRule = parentRule;
    for (const complex of node.prelude.children) {
      let isGlobalBlock = false;
      for (let index = 0; index < complex.children.length; index++) {
        const child = complex.children[index];
        if (!child) continue;
        const at = child.selectors.findIndex(isGlobalBlockSelector);
        // Every selector after :global is unscoped
        if (isGlobalBlock) this.relative(child).isGlobalLike = true;
        if (
          at === 0 &&
          !(child.selectors.length > 1 && index === 0 && parentRule === null)
        ) {
          // `child` starts with `:global`
          meta.isGlobalBlock = isGlobalBlock = true;
          for (const selector of child.selectors.slice(1))
            this.markUsedShallow(selector);
        }
      }
    }
    this.analyzeCss(node.prelude, node);
    this.analyzeCss(node.block, node);
  }

  // --- css-prune.js ---

  private prune(node: CssNode): void {
    if (node.type === "Rule" && this.rule(node).isGlobalBlock) {
      this.prune(node.prelude);
      return;
    }
    if (node.type === "ComplexSelector") {
      this.pruneComplex(node);
      return;
    }
    for (const child of cssChildren(node)) this.prune(child);
  }

  private pruneComplex(node: ComplexSelector): void {
    const meta = this.complex(node);
    const selectors = this.relativeSelectors(node);
    const { rule } = meta;
    // invariant: a complex selector is analyzed inside its rule.
    if (rule === null) return;
    // Global rules don't depend on an element in this component
    if (this.everyIsGlobal(selectors, 0, selectors.length, rule)) {
      meta.used = true;
    }
    // Matching an element can mark the selectors in `:is(…)`, `:has(…)`,
    // `:not(…)` or a parent rule used, so svelte tries every element. Without
    // those, the first match is enough.
    const marks = selectors.some(marksOthers);
    if (meta.used && !marks) return;
    for (const element of this.elements) {
      if (this.applySelector(selectors, rule, element, BACKWARD)) {
        meta.used = true;
        if (!marks) return;
      }
    }
  }

  private relativeSelectors(node: ComplexSelector): RelativeSelector[] {
    const selectors = this.truncate(node);
    const rule = this.complex(node).rule;
    if (rule && this.rule(rule).parentRule && selectors.length > 0) {
      // nesting could be inside pseudo classes like :is, :has or :where
      const hasNesting = selectors.some((selector) =>
        hasNestingSelector(selector),
      );
      if (!hasNesting) {
        if (selectors[0]?.combinator === null) {
          selectors[0] = this.copyRelative(selectors[0], {
            combinator: DESCENDANT_COMBINATOR,
          });
        }
        selectors.unshift(NESTING_SELECTOR);
      }
    }
    return selectors;
  }

  private truncate(node: ComplexSelector): RelativeSelector[] {
    const i = node.children.findLastIndex((child) => {
      const meta = this.relative(child);
      const first = child.selectors[0];
      return (
        // not after a :global selector
        !meta.isGlobalLike &&
        !(
          first?.type === "PseudoClassSelector" &&
          first.name === "global" &&
          first.args === null
        ) &&
        // not a :global(...) without a scoped :has/is/where(...) modifier
        !meta.isGlobal
      );
    });
    return node.children.slice(0, i + 1).map((child) => {
      // In `:root.y:has(...)`, `y` is unscoped, but `:has(...)` is scoped
      // if not global, so only `:has` counts.
      const root = child.selectors.find(
        (s) => s.type === "PseudoClassSelector" && s.name === "root",
      );
      if (!root || this.relative(child).isGlobalLike) return child;
      return this.copyRelative(child, {
        selectors: child.selectors.filter(
          (s) => s.type === "PseudoClassSelector" && s.name === "has",
        ),
      });
    });
  }

  private applySelector(
    relatives: readonly RelativeSelector[],
    rule: Rule,
    element: Element,
    direction: Direction,
    from = 0,
    to = relatives.length,
  ): boolean {
    if (from >= to) return false;
    const index = direction === FORWARD ? from : to - 1;
    const relative = relatives[index];
    if (!relative) return false;
    const restFrom = direction === FORWARD ? from + 1 : from;
    const restTo = direction === FORWARD ? to : to - 1;
    return (
      this.mightApply(relative, rule, element, direction) &&
      this.applyCombinator(
        relative,
        relatives,
        restFrom,
        restTo,
        rule,
        element,
        direction,
      )
    );
  }

  private applyCombinator(
    relative: RelativeSelector,
    relatives: readonly RelativeSelector[],
    from: number,
    to: number,
    rule: Rule,
    node: Element,
    direction: Direction,
  ): boolean {
    let combinator: AST.CSS.Combinator | null | undefined = relative.combinator;
    if (direction === FORWARD)
      combinator = from < to ? relatives[from]?.combinator : undefined;
    if (!combinator) return true;

    switch (combinator.name) {
      case " ":
      case ">": {
        const adjacent = combinator.name === ">";
        const parents =
          direction === FORWARD
            ? this.descendantElements(node, adjacent)
            : this.ancestorElements(node, adjacent);
        let matched = false;
        for (const parent of parents) {
          if (this.applySelector(relatives, rule, parent, direction, from, to))
            matched = true;
        }
        return (
          matched ||
          (direction === BACKWARD &&
            (!adjacent ||
              parents.length === 0 ||
              this.hasUnknownParent(node)) &&
            this.everyIsGlobal(relatives, from, to, rule))
        );
      }
      case "+":
      case "~": {
        const siblings = this.possibleElementSiblings(
          node,
          direction,
          combinator.name === "+",
        );
        let matched = false;
        for (const sibling of siblings.keys()) {
          // The others are render tags, slots and components.
          if (
            sibling.type === "RegularElement" ||
            sibling.type === "SvelteElement"
          ) {
            if (
              this.applySelector(relatives, rule, sibling, direction, from, to)
            ) {
              matched = true;
            }
          } else {
            // `{@render foo()}<p>foo</p>` with `:global(.x) + p` is a match
            const only = to - from === 1 ? relatives[from] : undefined;
            if (only && this.relative(only).isGlobal) matched = true;
          }
        }
        return (
          matched ||
          (direction === BACKWARD &&
            this.elementParent(node) === null &&
            this.everyIsGlobal(relatives, from, to, rule))
        );
      }
      default:
        return true;
    }
  }

  private everyIsGlobal(
    relatives: readonly RelativeSelector[],
    from: number,
    to: number,
    rule: Rule,
  ): boolean {
    for (let i = from; i < to; i++) {
      const relative = relatives[i];
      if (!relative || !this.isGlobal(relative, rule)) return false;
    }
    return true;
  }

  /** svelte's `is_global` from css-prune.js. */
  private isGlobal(selector: RelativeSelector, rule: Rule): boolean {
    const meta = this.relative(selector);
    if (meta.isGlobal || meta.isGlobalLike) return true;
    let explicitlyGlobal = false;
    for (const s of selector.selectors) {
      let list: SelectorList | null = null;
      let canBeGlobal = false;
      let owner = rule;
      if (s.type === "PseudoClassSelector") {
        if ((s.name === "is" || s.name === "where") && s.args) {
          list = s.args;
        } else {
          canBeGlobal = isUnscopedPseudoClass(s);
        }
      }
      if (s.type === "NestingSelector") {
        const parent = this.rule(rule).parentRule;
        if (parent !== null) {
          owner = parent;
          list = parent.prelude;
        }
      }
      const hasGlobal = Boolean(
        list?.children.some((complex) =>
          complex.children.every((relative) => this.isGlobal(relative, owner)),
        ),
      );
      explicitlyGlobal ||= hasGlobal;
      if (!hasGlobal && !canBeGlobal) return false;
    }
    return explicitlyGlobal || selector.selectors.length === 0;
  }

  private parentRules(rule: Rule): Rule[] {
    const rules: Rule[] = [];
    let current: Rule | null = rule;
    while (current) {
      rules.push(current);
      current = this.rule(current).parentRule;
    }
    return rules;
  }

  private mightApply(
    relative: RelativeSelector,
    rule: Rule,
    element: Element,
    direction: Direction,
  ): boolean {
    let includeSelf: boolean | undefined;
    for (const selector of relative.selectors) {
      if (
        selector.type === "PseudoClassSelector" &&
        selector.name === "has" &&
        selector.args
      ) {
        if (includeSelf === undefined) {
          // A :has in a global selector includes the element itself, since
          // the global selector might be for an element outside the
          // component: :root:has(.scoped), :global(.foo):has(.scoped)
          const rules = this.parentRules(rule);
          includeSelf =
            rules.some((r) =>
              r.prelude.children.some((c) =>
                c.children.some((s) => this.isGlobal(s, r)),
              ),
            ) ||
            (rules.at(-1)?.prelude.children ?? []).some((c) =>
              c.children.some((r) =>
                r.selectors.some(
                  (s) =>
                    s.type === "PseudoClassSelector" &&
                    (s.name === "root" || (s.name === "global" && s.args)),
                ),
              ),
            );
        }
        // Since `.x:has(.y)` looks down the tree, what's in :has(...) is
        // matched first, as if it were `.x .y`.
        let matched = false;
        for (const complex of selector.args.children) {
          const [first, ...rest] = this.truncate(complex);
          // if it was just a :global(...)
          if (!first) {
            this.complex(complex).used = true;
            matched = true;
            continue;
          }
          if (includeSelf) {
            const includingSelf = [
              first.combinator
                ? this.copyRelative(first, { combinator: null })
                : first,
              ...rest,
            ];
            if (this.applySelector(includingSelf, rule, element, FORWARD)) {
              this.complex(complex).used = true;
              matched = true;
            }
          }
          const excludingSelf = [
            ANY_SELECTOR,
            first.combinator
              ? first
              : this.copyRelative(first, { combinator: DESCENDANT_COMBINATOR }),
            ...rest,
          ];
          if (this.applySelector(excludingSelf, rule, element, FORWARD)) {
            this.complex(complex).used = true;
            matched = true;
          }
        }
        if (!matched) return false;
        continue;
      }

      if (selector.type === "Percentage" || selector.type === "Nth") continue;

      const name = selector.name.includes("\\")
        ? selector.name.replace(BACKSLASH_AND_FOLLOWING, "$1")
        : selector.name;

      switch (selector.type) {
        case "PseudoClassSelector": {
          if (name === "host" || name === "root") return false;
          if (
            name === "global" &&
            selector.args !== null &&
            relative.selectors.length === 1
          ) {
            return this.applySelector(
              selector.args.children[0]?.children ?? [],
              rule,
              element,
              BACKWARD,
            );
          }
          // Everything after a :global is global, so a potential match
          if (name === "global" && selector.args === null) return true;
          // :not(...) stays unscoped, so all of it counts as used
          if (name === "not" && selector.args) {
            for (const complex of selector.args.children)
              this.markUsedDeep(complex);
            break;
          }
          if ((name === "is" || name === "where") && selector.args) {
            let matched = false;
            for (const complex of selector.args.children) {
              const relatives = this.truncate(complex);
              if (relatives.length === 0) {
                this.complex(complex).used = true;
                matched = true;
              } else if (
                this.applySelector(relatives, rule, element, BACKWARD)
              ) {
                this.complex(complex).used = true;
                matched = true;
              } else if (complex.children.length > 1) {
                // `foo :is(bar baz)` can also mean bar is an ancestor of
                // foo and baz a descendant; svelte assumes it matches.
                this.complex(complex).used = true;
                matched = true;
              }
            }
            if (!matched) return false;
          }
          break;
        }
        case "PseudoElementSelector":
          break;
        case "AttributeSelector": {
          const whitelisted = WHITELIST_ATTRIBUTE_SELECTOR.get(
            element.name.toLowerCase(),
          );
          const flags = selector.flags?.toLowerCase() ?? "";
          if (
            !whitelisted?.includes(selector.name.toLowerCase()) &&
            !attributeMatches(
              element,
              selector.name,
              selector.value,
              selector.matcher,
              flags.includes("i") ||
                (!flags.includes("s") &&
                  CASE_INSENSITIVE_ATTRIBUTES.has(selector.name.toLowerCase())),
            )
          ) {
            return false;
          }
          break;
        }
        case "ClassSelector":
          if (!attributeMatches(element, "class", name, "~=", false))
            return false;
          break;
        case "IdSelector":
          if (!attributeMatches(element, "id", name, "=", false)) return false;
          break;
        case "TypeSelector":
          if (
            element.name.toLowerCase() !== name.toLowerCase() &&
            name !== "*" &&
            element.type !== "SvelteElement"
          ) {
            return false;
          }
          break;
        case "NestingSelector": {
          let matched = false;
          const parent = this.rule(rule).parentRule;
          // `&` in a rule that isn't nested matches nothing.
          if (parent === null) return false;
          for (const complex of parent.prelude.children) {
            if (
              this.applySelector(
                this.relativeSelectors(complex),
                parent,
                element,
                direction,
              ) ||
              complex.children.every((s) => this.isGlobal(s, parent))
            ) {
              this.complex(complex).used = true;
              matched = true;
            }
          }
          if (!matched) return false;
          break;
        }
      }
    }
    // possible match
    return true;
  }

  private ancestorElements(
    node: Node,
    adjacentOnly: boolean,
    seen = new Set<AST.SnippetBlock>(),
  ): Element[] {
    const ancestors: Element[] = [];
    const path = this.pathOf(node);
    let i = path.length;
    while (i--) {
      const parent = path[i];
      if (!parent) continue;
      if (parent.type === "SnippetBlock") {
        const snippet = parent;
        if (!seen.has(snippet)) {
          seen.add(snippet);
          const sites = this.sitesOf.get(snippet);
          for (const site of sites ?? []) {
            ancestors.push(...this.ancestorElements(site, adjacentOnly, seen));
          }
          // Places that render one snippet share ancestors.
          if ((sites?.size ?? 0) > 1) return [...new Set(ancestors)];
        }
        break;
      }
      if (parent.type === "RegularElement" || parent.type === "SvelteElement") {
        // Elements in an <option> are also descendants of the
        // <selectedcontent> in its <select>, which clones the selected
        // option's content.
        if (parent.type === "RegularElement" && parent.name === "option") {
          const isDirectChild = ancestors.length === 0;
          const select = path.findLast(
            (element, j) =>
              element.type === "RegularElement" &&
              element.name === "select" &&
              j < i,
          );
          if (select && (!adjacentOnly || isDirectChild)) {
            const selectedcontent = findSelectedcontent(select);
            if (adjacentOnly && isDirectChild && selectedcontent) {
              return [selectedcontent, parent];
            }
            if (selectedcontent) ancestors.push(selectedcontent);
          }
        }
        ancestors.push(parent);
        if (adjacentOnly) break;
      }
    }
    return ancestors;
  }

  private descendantElements(
    node: Element,
    adjacentOnly: boolean,
    seen = new Set<AST.SnippetBlock>(),
  ): Element[] {
    const descendants: Element[] = [];
    const visit = (child: Node): void => {
      if (child.type === "RegularElement" || child.type === "SvelteElement") {
        descendants.push(child);
        if (!adjacentOnly) visitChildren(child);
      } else if (child.type === "RenderTag") {
        for (const snippet of this.snippets(child)) {
          if (seen.has(snippet)) continue;
          seen.add(snippet);
          visit(snippet.body);
        }
      } else {
        visitChildren(child);
      }
    };
    const visitChildren = (child: Node): void =>
      forEachChild(child, visit, markupVisitorKeys);

    visit(node.fragment);

    // <selectedcontent> clones the selected <option>'s content, so what's
    // in the <option>s of its <select> are its descendants too.
    if (node.type === "RegularElement" && node.name === "selectedcontent") {
      const select = this.pathOf(node).findLast(
        (element) =>
          element.type === "RegularElement" && element.name === "select",
      );
      if (select) {
        const inSelect = (child: Node, insideOption: boolean): void => {
          if (child.type === "RegularElement" && child.name === "option") {
            forEachChild(child, (c) => inSelect(c, true), markupVisitorKeys);
          } else if (insideOption) {
            visit(child);
          } else {
            forEachChild(child, (c) => inSelect(c, false), markupVisitorKeys);
          }
        };
        inSelect(select, false);
      }
    }
    return descendants;
  }

  /**
   * svelte's `has_unknown_ancestor`: whether a component is between the
   * node and its nearest element, so what it renders may be the parent.
   */
  private hasUnknownParent(
    node: Node,
    seen = new Set<AST.SnippetBlock>(),
  ): boolean {
    const parent = this.pathOf(node).findLast(
      ({ type }) =>
        type === "RegularElement" ||
        type === "SvelteElement" ||
        type === "SnippetBlock" ||
        isComponentLike(type),
    );
    if (parent === undefined) return false;
    if (parent.type !== "SnippetBlock") return isComponentLike(parent.type);
    if (seen.has(parent)) return false;
    seen.add(parent);
    for (const site of this.sitesOf.get(parent) ?? []) {
      if (isComponentLike(site.type) || this.hasUnknownParent(site, seen))
        return true;
    }
    return false;
  }

  private elementParent(node: Node): Node | null {
    const path = this.pathOf(node);
    let i = path.length;
    while (i--) {
      const parent = path[i];
      if (!parent) continue;
      if (parent.type === "RegularElement" || parent.type === "SvelteElement")
        return parent;
    }
    return null;
  }

  private possibleElementSiblings(
    node: Node,
    direction: Direction,
    adjacentOnly: boolean,
    seen = new Set<AST.SnippetBlock>(),
  ): Map<Node, Existence> {
    const result = new Map<Node, Existence>();
    const path = this.pathOf(node);
    let current: Node | undefined = node;
    let i = path.length;
    while (i--) {
      // invariant: a path alternates nodes and their fragments.
      const fragment = path[i--];
      if (fragment?.type !== "Fragment") break;
      let j =
        fragment.nodes.findIndex((child) => child === current) +
        (direction === FORWARD ? 1 : -1);
      for (
        let sibling = fragment.nodes[j];
        sibling !== undefined;
        sibling = fragment.nodes[j]
      ) {
        if (sibling.type === "RegularElement") {
          const hasSlot = sibling.attributes.some(
            (attribute) =>
              attribute.type === "Attribute" &&
              attribute.name.toLowerCase() === "slot",
          );
          if (!hasSlot) {
            result.set(sibling, NODE_DEFINITELY_EXISTS);
            if (adjacentOnly) return result;
          }
          // Slots, render tags and <svelte:element>s could resolve to no
          // siblings, so keep looking for a definite one even with `+`.
        } else if (isBlock(sibling) || sibling.type === "Component") {
          if (sibling.type === "SlotElement" || sibling.type === "Component") {
            result.set(sibling, NODE_PROBABLY_EXISTS);
          }
          const possibleLastChild = this.possibleNestedSiblings(
            sibling,
            direction,
            adjacentOnly,
          );
          addToMap(possibleLastChild, result);
          if (
            adjacentOnly &&
            sibling.type !== "Component" &&
            hasDefiniteElements(possibleLastChild)
          ) {
            return result;
          }
        } else if (sibling.type === "SvelteElement") {
          result.set(sibling, NODE_PROBABLY_EXISTS);
        } else if (sibling.type === "RenderTag") {
          result.set(sibling, NODE_PROBABLY_EXISTS);
          for (const snippet of this.snippets(sibling)) {
            addToMap(
              this.possibleNestedSiblings(snippet, direction, adjacentOnly),
              result,
            );
          }
        }
        j = direction === FORWARD ? j + 1 : j - 1;
      }

      current = path[i];
      if (!current) break;
      if (
        current.type === "Component" ||
        current.type === "SvelteComponent" ||
        current.type === "SvelteSelf"
      ) {
        continue;
      }
      if (current.type === "SnippetBlock") {
        const snippet = current;
        if (seen.has(snippet)) break;
        seen.add(snippet);
        const sites = this.sitesOf.get(snippet) ?? new Set();
        for (const site of sites) {
          const siblings = this.possibleElementSiblings(
            site,
            direction,
            adjacentOnly,
            seen,
          );
          addToMap(siblings, result);
          if (adjacentOnly && sites.size === 1 && hasDefiniteElements(siblings))
            return result;
        }
      }
      if (!isBlock(current)) break;
      if (current.type === "EachBlock" && fragment === current.body) {
        // `{#each ...}<a /><b />{/each}`: `<b>` can be before `<a />`
        addToMap(
          this.possibleNestedSiblings(current, direction, adjacentOnly),
          result,
        );
      }
    }
    return result;
  }

  private possibleNestedSiblings(
    node: Node,
    direction: Direction,
    adjacentOnly: boolean,
    seen = new Set<AST.SnippetBlock>(),
  ): Map<Node, Existence> {
    const fragments: (AST.Fragment | null | undefined)[] = [];
    // eslint-disable-next-line typescript/switch-exhaustiveness-check -- any other node holds no fragment the sibling could be in
    switch (node.type) {
      case "EachBlock": {
        const each = node;
        fragments.push(each.body, each.fallback);
        break;
      }
      case "IfBlock": {
        const block = node;
        fragments.push(block.consequent, block.alternate);
        break;
      }
      case "AwaitBlock": {
        const block = node;
        fragments.push(block.pending, block.then, block.catch);
        break;
      }
      case "KeyBlock":
      case "SlotElement":
        fragments.push(node.fragment);
        break;
      case "SnippetBlock": {
        const snippet = node;
        if (seen.has(snippet)) return new Map();
        seen.add(snippet);
        fragments.push(snippet.body);
        break;
      }
      case "Component": {
        const component = node;
        fragments.push(component.fragment);
        for (const snippet of this.snippets(component))
          fragments.push(snippet.body);
        break;
      }
    }

    const result = new Map<Node, Existence>();
    let exhaustive =
      node.type !== "SlotElement" && node.type !== "SnippetBlock";
    for (const fragment of fragments) {
      if (fragment == null) {
        exhaustive = false;
        continue;
      }
      const map = this.loopChild(fragment.nodes, direction, adjacentOnly, seen);
      exhaustive &&= hasDefiniteElements(map);
      addToMap(map, result);
    }
    if (!exhaustive) {
      for (const key of result.keys()) result.set(key, NODE_PROBABLY_EXISTS);
    }
    return result;
  }

  private loopChild(
    children: readonly Node[],
    direction: Direction,
    adjacentOnly: boolean,
    seen: Set<AST.SnippetBlock>,
  ): Map<Node, Existence> {
    const result = new Map<Node, Existence>();
    let i = direction === FORWARD ? 0 : children.length - 1;
    while (i >= 0 && i < children.length) {
      const child = children[i];
      if (!child) break;
      if (child.type === "RegularElement") {
        result.set(child, NODE_DEFINITELY_EXISTS);
        if (adjacentOnly) break;
      } else if (child.type === "SvelteElement") {
        result.set(child, NODE_PROBABLY_EXISTS);
      } else if (child.type === "RenderTag") {
        for (const snippet of this.snippets(child)) {
          addToMap(
            this.possibleNestedSiblings(snippet, direction, adjacentOnly, seen),
            result,
          );
        }
      } else if (isBlock(child)) {
        const childResult = this.possibleNestedSiblings(
          child,
          direction,
          adjacentOnly,
          seen,
        );
        addToMap(childResult, result);
        if (adjacentOnly && hasDefiniteElements(childResult)) break;
      }
      i = direction === FORWARD ? i + 1 : i - 1;
    }
    return result;
  }

  // --- css-warn.js ---

  private warnUnused(
    node: CssNode,
    path: CssNode[],
    warn: (
      node: AST.CSS.ComplexSelector,
      code: string,
      message: string,
    ) => void,
  ): void {
    switch (node.type) {
      case "Atrule":
        if (isKeyframes(node)) return;
        break;
      case "PseudoClassSelector":
        if (node.name !== "is" && node.name !== "where") return;
        break;
      case "PseudoElementSelector":
        return;
      case "ComplexSelector": {
        const outer = path.at(-4);
        if (
          !this.complex(node).used &&
          // `.unused:is(.unused)` warns once
          (path.at(-2)?.type !== "PseudoClassSelector" ||
            (outer?.type === "ComplexSelector" && this.complex(outer).used))
        ) {
          const { content } = this.stylesheet;
          const text = content.styles.slice(
            node.start - content.start,
            node.end - content.start,
          );
          warn(
            node,
            "css_unused_selector",
            `Unused CSS selector "${text}"\nhttps://svelte.dev/e/css_unused_selector`,
          );
        }
        break;
      }
      case "Rule":
        if (this.rule(node).isGlobalBlock) {
          path.push(node);
          this.warnUnused(node.prelude, path, warn);
          path.pop();
          return;
        }
        break;
    }
    path.push(node);
    for (const child of cssChildren(node)) this.warnUnused(child, path, warn);
    path.pop();
  }
}

function hasNestingSelector(node: CssNode): boolean {
  if (node.type === "NestingSelector") return true;
  for (const child of cssChildren(node)) {
    if (hasNestingSelector(child)) return true;
  }
  return false;
}

/** Whether matching `node` can mark other selectors used. */
function marksOthers(node: CssNode): boolean {
  if (node.type === "NestingSelector") return true;
  if (node.type === "PseudoClassSelector" && node.args) return true;
  for (const child of cssChildren(node)) {
    if (marksOthers(child)) return true;
  }
  return false;
}

function findSelectedcontent(select: Node): AST.RegularElement | null {
  let found: AST.RegularElement | null = null;
  const visit = (node: Node): void => {
    if (found) return;
    if (node.type === "RegularElement" && node.name === "selectedcontent") {
      found = node;
      return;
    }
    forEachChild(node, visit, markupVisitorKeys);
  };
  visit(select);
  return found;
}

function isBlock(node: Node): boolean {
  return (
    node.type === "IfBlock" ||
    node.type === "EachBlock" ||
    node.type === "AwaitBlock" ||
    node.type === "KeyBlock" ||
    node.type === "SlotElement"
  );
}

function hasDefiniteElements(result: ReadonlyMap<Node, Existence>): boolean {
  for (const exists of result.values()) {
    if (exists === NODE_DEFINITELY_EXISTS) return true;
  }
  return false;
}

function addToMap(
  from: ReadonlyMap<Node, Existence>,
  to: Map<Node, Existence>,
): void {
  for (const [element, exists] of from) {
    const existing = to.get(element);
    to.set(
      element,
      existing === undefined || exists > existing ? exists : existing,
    );
  }
}

const isComponentLike = (type: string) =>
  type === "Component" || type === "SvelteComponent" || type === "SvelteSelf";

const UPPERCASE = /[A-Z]/g;
// CSS folds only ASCII, where `toLowerCase` also folds `É`.
const asciiLower = (value: string) =>
  value.replace(UPPERCASE, (char) => char.toLowerCase());

function testAttribute(
  operator: string | null,
  expected: string,
  caseInsensitive: boolean,
  actual: string,
): boolean {
  let want = expected;
  let value = actual;
  if (caseInsensitive) {
    want = asciiLower(want);
    value = asciiLower(value);
  }
  switch (operator) {
    case "=":
      return value === want;
    case "~=":
      return value.split(WHITESPACE).includes(want);
    case "|=":
      return `${value}-`.startsWith(`${want}-`);
    case "^=":
      return value.startsWith(want);
    case "$=":
      return value.endsWith(want);
    case "*=":
      return value.includes(want);
    default:
      throw new SvelteAstError("SA_INTERNAL", "this shouldn't happen");
  }
}

function attributeMatches(
  node: Element,
  name: string,
  expected: string | null,
  operator: string | null,
  caseInsensitive: boolean,
): boolean {
  const nameLower = name.toLowerCase();
  for (const attribute of node.attributes) {
    if (attribute.type === "SpreadAttribute") return true;
    if (attribute.type === "BindDirective" && attribute.name === name)
      return true;
    // match attributes against their directive, but not exactly
    if (attribute.type === "StyleDirective" && nameLower === "style")
      return true;
    if (attribute.type === "ClassDirective" && nameLower === "class") {
      if (operator === "~=") {
        const matches = caseInsensitive
          ? asciiLower(attribute.name) === asciiLower(expected ?? "")
          : attribute.name === expected;
        if (matches) return true;
      } else {
        return true;
      }
    }
    if (attribute.type !== "Attribute") continue;
    if (attribute.name.toLowerCase() !== nameLower) continue;
    if (expected === null) return true;
    if (attribute.value === true) continue;

    const { value } = attribute;
    if (
      Array.isArray(value) &&
      value.length === 1 &&
      value[0]?.type === "Text"
    ) {
      if (testAttribute(operator, expected, caseInsensitive, value[0].data))
        return true;
      // a later spread or directive may still match
      continue;
    }

    const chunks = Array.isArray(value) ? value : [value];
    const possible = new Set<string>();
    let previous: string[] = [];
    for (const chunk of chunks) {
      const current = possibleValues(
        chunk,
        nameLower === "class",
        chunks.length > 1,
      );
      // impossible to find out all combinations
      if (!current) return true;
      if (previous.length > 0) {
        const startWithSpace: string[] = [];
        const remaining: string[] = [];
        for (const candidate of current) {
          if (STARTS_WITH_WHITESPACE.test(candidate))
            startWithSpace.push(candidate);
          else remaining.push(candidate);
        }
        if (remaining.length > 0) {
          if (startWithSpace.length > 0) {
            for (const candidate of previous) possible.add(candidate);
          }
          const combined: string[] = [];
          for (const prefix of previous) {
            for (const candidate of remaining)
              combined.push(prefix + candidate);
          }
          previous = combined;
          for (const candidate of startWithSpace) {
            if (ENDS_WITH_WHITESPACE.test(candidate)) possible.add(candidate);
            else previous.push(candidate);
          }
          continue;
        }
        for (const candidate of previous) possible.add(candidate);
        previous = [];
      }
      for (const candidate of current) {
        if (ENDS_WITH_WHITESPACE.test(candidate)) possible.add(candidate);
        else previous.push(candidate);
      }
      if (previous.length < current.length) previous.push(" ");
      // might grow exponentially, bail out
      if (previous.length > 20) return true;
    }
    for (const candidate of previous) possible.add(candidate);
    for (const candidate of possible) {
      if (testAttribute(operator, expected, caseInsensitive, candidate))
        return true;
    }
  }
  return false;
}

function possibleValues(
  chunk: AST.Text | AST.ExpressionTag,
  isClass: boolean,
  interpolated: boolean,
): string[] | null {
  const values = new Set<unknown>();
  if (chunk.type === "Text") values.add(chunk.data);
  else gatherPossibleValues(chunk.expression, isClass, values);
  if (values.has(UNKNOWN)) return null;
  const hasNull = values.delete(null);
  const texts = [...values].map((value) => String(value));
  // On its own `null` removes the attribute; in a template it's empty text.
  if (hasNull && interpolated) texts.push("");
  return texts;
}

function gatherPossibleValues(
  expression: Expression,
  isClass: boolean,
  set: Set<unknown>,
  isNested = false,
): void {
  const node = skipTypeWrappers(expression);
  // no point going any further
  if (set.has(UNKNOWN)) return;
  switch (node.type) {
    case "Literal":
      set.add(node.value);
      return;
    case "ConditionalExpression":
      gatherPossibleValues(node.consequent, isClass, set, isNested);
      gatherPossibleValues(node.alternate, isClass, set, isNested);
      return;
    case "LogicalExpression":
      if (node.operator === "&&") {
        // The left side counts only when it's falsy, which keeps
        // `class={[condition && 'blah']}` from giving up on `condition`.
        const left = new Set<unknown>();
        gatherPossibleValues(node.left, isClass, left, isNested);
        if (left.has(UNKNOWN)) {
          // clsx drops falsy values in a nested `class`
          if (!isClass || !isNested) {
            set.add("");
            set.add(false);
            set.add(Number.NaN);
            set.add(0);
          }
        } else {
          for (const value of left) {
            if (!value && (!isClass || !isNested)) set.add(value);
          }
        }
        gatherPossibleValues(node.right, isClass, set, isNested);
      } else {
        gatherPossibleValues(node.left, isClass, set, isNested);
        gatherPossibleValues(node.right, isClass, set, isNested);
      }
      return;
    case "ArrayExpression":
      if (isClass) {
        for (const entry of node.elements) {
          if (entry?.type === "SpreadElement") set.add(UNKNOWN);
          else if (entry) gatherPossibleValues(entry, isClass, set, true);
        }
        return;
      }
      break;
    case "ObjectExpression":
      if (isClass) {
        for (const property of node.properties) {
          if (
            property.type === "Property" &&
            !property.computed &&
            (property.key.type === "Identifier" ||
              property.key.type === "Literal")
          ) {
            set.add(
              property.key.type === "Identifier"
                ? property.key.name
                : String(property.key.value),
            );
          } else {
            set.add(UNKNOWN);
          }
        }
        return;
      }
      break;
  }
  set.add(UNKNOWN);
}
