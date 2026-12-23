// The markup warnings svelte's compiler gives besides the a11y ones, from
// svelte 5's phases/2-analyze/visitors: block_empty, the attribute
// checks in shared/element.js and shared/attribute.js, the checks in
// RegularElement.js, BindDirective.js and the deprecations. svelte is
// MIT licensed.

import { invalidWithAncestor, invalidWithParent } from "./html-tree-validation";
import { type MarkupHooks, MarkupWalk } from "./markup-walk";
import type { Binding, Scope } from "./scope";
import type { ScopesInternal } from "./scope-warnings";
import { skipTypeWrappers } from "./skip-type-wrappers";
import type { Expression, Identifier, Pattern } from "./types/estree";
import type { AST } from "./types/svelte-ast";

type Node = AST.SvelteNode;
type Element = AST.ElementLike;
interface Span {
  start: number;
  end: number;
}
type Warn = (node: Span, code: string, message: string) => void;

interface TemplateWarningsOptions {
  runes: boolean;
  source: string;
  filename: string | undefined;
  customElement: boolean;
  async: boolean;
  scopes: () => ScopesInternal;
}

const link = (code: string) => `\nhttps://svelte.dev/e/${code}`;

// svelte's utils.js.
const VOID = new Set(
  "area base br col command embed hr img input keygen link meta param source track wbr".split(
    " ",
  ),
);
const SVG = new Set(
  "altGlyph altGlyphDef altGlyphItem animate animateColor animateMotion animateTransform circle clipPath color-profile cursor defs desc discard ellipse feBlend feColorMatrix feComponentTransfer feComposite feConvolveMatrix feDiffuseLighting feDisplacementMap feDistantLight feDropShadow feFlood feFuncA feFuncB feFuncG feFuncR feGaussianBlur feImage feMerge feMergeNode feMorphology feOffset fePointLight feSpecularLighting feSpotLight feTile feTurbulence filter font font-face font-face-format font-face-name font-face-src font-face-uri foreignObject g glyph glyphRef hatch hatchpath hkern image line linearGradient marker mask mesh meshgradient meshpatch meshrow metadata missing-glyph mpath path pattern polygon polyline radialGradient rect set solidcolor stop svg switch symbol text textPath tref tspan unknown use view vkern".split(
    " ",
  ),
);
const MATHML = new Set(
  "annotation annotation-xml maction math merror mfrac mi mmultiscripts mn mo mover mpadded mphantom mprescripts mroot mrow ms mspace msqrt mstyle msub msubsup msup mtable mtd mtext mtr munder munderover semantics".split(
    " ",
  ),
);
const REACT_ATTRIBUTES: ReadonlyMap<string, string> = new Map([
  ["className", "class"],
  ["htmlFor", "for"],
]);
const PASSIVE_EVENTS = new Set(["touchstart", "touchmove"]);
const NAMESPACE_PREFIX = /[a-zA-Z-]*:/g;
const NOT_IDENTIFIER = /[^a-zA-Z0-9_$]/g;
const LEADING_DIGIT = /^[0-9]/;
const PATH_SEPARATOR = /[/\\]/;

/**
 * The markup warnings svelte's compiler gives besides the `a11y_…` and
 * `css_unused_selector` ones, in svelte's order, without the ones a
 * `<!-- svelte-ignore -->` comment silences.
 */
export function templateWarnings(
  ast: AST.Root,
  options: TemplateWarningsOptions,
  warn: Warn,
  hooks?: MarkupHooks,
): void {
  new TemplateWarnings(ast, options, warn, hooks).walk(ast);
}

class TemplateWarnings extends MarkupWalk {
  private readonly ast: AST.Root;
  private readonly options: TemplateWarningsOptions;
  private readonly report: Warn;
  // The names value imports declare, read from the scripts without scopes.
  private imports: Set<string> | undefined;
  // The open `{#each}` blocks with a `...rest` in their context, and the
  // codes ignored at each.
  private readonly restEaches = new Map<Node, ReadonlySet<string>>();

  constructor(
    ast: AST.Root,
    options: TemplateWarningsOptions,
    warn: Warn,
    hooks?: MarkupHooks,
  ) {
    super(options.runes, hooks);
    this.ast = ast;
    this.options = options;
    this.report = warn;
  }

  private warn(
    ignores: ReadonlySet<string>,
    node: Span,
    code: string,
    message: string,
  ): void {
    if (!ignores.has(code)) this.report(node, code, message + link(code));
  }

  protected override visitNode(node: Node, ignores: ReadonlySet<string>): void {
    switch (node.type) {
      case "RegularElement":
        this.placement(node, ignores);
        this.validateElement(node, ignores);
        this.componentNameLowercase(node, ignores);
        this.selfClosing(node, ignores);
        this.directives(node, ignores);
        break;
      case "SvelteElement":
        this.validateElement(node, ignores);
        this.directives(node, ignores);
        break;
      case "SvelteComponent":
        this.warn(
          ignores,
          node,
          "svelte_component_deprecated",
          "`<svelte:component>` is deprecated — components are dynamic by default in runes mode",
        );
        this.component(node, ignores);
        break;
      case "SvelteSelf":
        if (!ignores.has("svelte_self_deprecated")) {
          const [name, basename] = this.selfName();
          this.warn(
            ignores,
            node,
            "svelte_self_deprecated",
            `\`<svelte:self>\` is deprecated — use self-imports (e.g. \`import ${name} from './${basename}'\`) instead`,
          );
        }
        this.component(node, ignores);
        break;
      case "Component":
        this.component(node, ignores);
        break;
      case "SvelteWindow":
      case "SvelteDocument":
      case "SvelteBody":
        for (const attribute of node.attributes) {
          if (
            attribute.type === "Attribute" &&
            attribute.name.startsWith("on")
          ) {
            const expression = expressionOf(attribute);
            if (expression !== null) {
              this.globalEventReference(attribute, expression, ignores);
            }
          }
        }
        this.directives(node, ignores);
        break;
      case "SlotElement":
        if (this.options.customElement) {
          // The slot is native, but its content goes to a component.
          this.slotAttribute(node, ignores);
        } else {
          this.warn(
            ignores,
            node,
            "slot_element_deprecated",
            "Using `<slot>` to render parent content is deprecated. Use `{@render ...}` tags instead",
          );
        }
        this.directives(node, ignores);
        break;
      case "IfBlock":
        this.blockEmpty(node.consequent, ignores);
        this.blockEmpty(node.alternate, ignores);
        break;
      case "EachBlock":
        this.blockEmpty(node.body, ignores);
        this.blockEmpty(node.fallback, ignores);
        break;
      case "AwaitBlock":
        if (this.options.async) {
          this.warn(
            ignores,
            node,
            "await_block_deprecated",
            "`{#await ...}` blocks are deprecated when `experimental.async` is enabled. Use `await` expressions instead",
          );
        }
        this.blockEmpty(node.pending, ignores);
        this.blockEmpty(node.then, ignores);
        this.blockEmpty(node.catch, ignores);
        break;
      case "KeyBlock":
        this.blockEmpty(node.fragment, ignores);
        break;
      case "SnippetBlock":
        this.blockEmpty(node.body, ignores);
        break;
      case "ConstTag":
        if (this.runes) {
          this.warn(
            ignores,
            node,
            "const_tag_deprecated",
            "`{@const ...}` is deprecated in runes mode. Use declaration tags with `$derived` instead. You can auto-migrate with `npx sv migrate const`",
          );
        }
        break;
      case "DebugTag":
        this.warn(
          ignores,
          node,
          "debug_tag_deprecated",
          "`{@debug ...}` is deprecated. Use `{$inspect(...)}` in runes mode instead",
        );
        break;
      case "SvelteFragment":
        this.warn(
          ignores,
          node,
          "svelte_fragment_deprecated",
          "`<svelte:fragment>` is deprecated. Use a `{#snippet ...}` block instead",
        );
        this.directives(node, ignores);
        break;
      case "TitleElement":
      case "SvelteBoundary":
      case "SvelteHead":
        this.directives(node, ignores);
        break;
    }
    super.visitNode(node, ignores);
  }

  protected override eachBody(
    node: AST.EachBlock,
    ignores: ReadonlySet<string>,
  ): void {
    const rest = node.context !== null && hasRest(node.context);
    if (rest) this.restEaches.set(node, ignores);
    super.eachBody(node, ignores);
    if (rest) this.restEaches.delete(node);
  }

  // --- elements ---

  /**
   * svelte's placement check: an element the browser would move out of
   * where it sits. svelte fails the build unless a block stands between,
   * and warns then, since the client builds each block on its own.
   */
  private placement(
    node: AST.RegularElement,
    ignores: ReadonlySet<string>,
  ): void {
    const parent = this.parentElement;
    if (parent === null || ignores.has("node_invalid_placement_ssr")) return;
    let pastParent = false;
    let inBlock = false;
    const ancestors = [parent];
    // `path` ends with `node` itself.
    for (let i = this.path.length - 2; i >= 0; i--) {
      const ancestor = this.path[i];
      if (!ancestor) continue;
      switch (ancestor.type) {
        case "IfBlock":
        case "EachBlock":
        case "AwaitBlock":
        case "KeyBlock":
          inBlock = true;
          break;
        case "RegularElement": {
          let message: string | null;
          if (pastParent) {
            ancestors.push(ancestor.name);
            message = invalidWithAncestor(node.name, ancestors);
          } else {
            if (ancestor.name !== parent) break;
            message = invalidWithParent(node.name, parent);
            pastParent = true;
          }
          if (message !== null && inBlock) {
            this.warn(
              ignores,
              node,
              "node_invalid_placement_ssr",
              `${message}. When rendering this component on the server, the resulting HTML will be modified by the browser (by moving, removing, or inserting elements), likely resulting in a \`hydration_mismatch\` warning`,
            );
          }
          break;
        }
        case "Component":
        case "SvelteComponent":
        case "SvelteElement":
        case "SvelteSelf":
        case "SnippetBlock":
          if (pastParent) return;
          break;
      }
    }
  }

  /** svelte's `validate_element`, for the warnings it gives. */
  private validateElement(
    node: AST.RegularElement | AST.SvelteElement,
    ignores: ReadonlySet<string>,
  ): void {
    this.slotAttribute(node, ignores);
    for (const attribute of node.attributes) {
      if (attribute.type !== "Attribute") continue;
      const { name } = attribute;
      if (this.runes) this.attributeQuoted(attribute, node, ignores);
      if (name.length > 2 && name.startsWith("on")) {
        const expression = expressionOf(attribute);
        if (expression !== null) {
          this.globalEventReference(attribute, expression, ignores);
        }
      }
      if (name === "is") {
        this.warn(
          ignores,
          attribute,
          "attribute_avoid_is",
          'The "is" attribute is not supported cross-browser and should be avoided',
        );
      }
      const correct = REACT_ATTRIBUTES.get(name);
      if (correct !== undefined) {
        this.warn(
          ignores,
          attribute,
          "attribute_invalid_property_name",
          `'${name}' is not a valid HTML attribute. Did you mean '${correct}'?`,
        );
      }
      this.attributeName(attribute, ignores);
    }
  }

  /** svelte's `validate_attribute`, for `attribute_quoted`. */
  private attributeQuoted(
    attribute: AST.Attribute,
    parent: Element,
    ignores: ReadonlySet<string>,
  ): void {
    const { value } = attribute;
    if (
      Array.isArray(value) &&
      value.length === 1 &&
      value[0]?.type === "ExpressionTag" &&
      (parent.type === "Component" ||
        parent.type === "SvelteComponent" ||
        parent.type === "SvelteSelf" ||
        (parent.type === "RegularElement" && isCustomElement(parent)))
    ) {
      this.warn(
        ignores,
        attribute,
        "attribute_quoted",
        "Quoted attributes on components and custom elements will be stringified in a future version of Svelte. If this isn't what you want, remove the quotes",
      );
    }
  }

  /** svelte's `validate_attribute_name`. */
  private attributeName(
    attribute: AST.Attribute,
    ignores: ReadonlySet<string>,
  ): void {
    const { name } = attribute;
    if (
      name.includes(":") &&
      !name.startsWith("xmlns:") &&
      !name.startsWith("xlink:") &&
      !name.startsWith("xml:")
    ) {
      this.warn(
        ignores,
        attribute,
        "attribute_illegal_colon",
        "Attributes should not contain ':' characters to prevent ambiguity with Svelte directives",
      );
    }
  }

  /**
   * svelte's `check_global_event_reference`: `onclick={onclick}` with no
   * `onclick` declared.
   */
  private globalEventReference(
    attribute: AST.Attribute,
    expression: Expression,
    ignores: ReadonlySet<string>,
  ): void {
    const value = skipTypeWrappers(expression);
    if (value.type !== "Identifier" || value.name !== attribute.name) return;
    if (ignores.has("attribute_global_event_reference")) return;
    if (this.resolve(value) !== null) return;
    this.warn(
      ignores,
      attribute,
      "attribute_global_event_reference",
      `You are referencing \`globalThis.${attribute.name}\`. Did you forget to declare a variable with that name?`,
    );
  }

  private componentNameLowercase(
    node: AST.RegularElement,
    ignores: ReadonlySet<string>,
  ): void {
    const { name } = node;
    if (!this.importNames().has(name)) return;
    if (ignores.has("component_name_lowercase")) return;
    // svelte looks the name up in the element's scope, which holds its
    // `let:` directives.
    const scopes = this.options.scopes();
    const own = scopes.declaredIn(node).get(name);
    const binding =
      own !== undefined && !isTypeOnly(own)
        ? own
        : valueBinding(scopes.scopeOf(node), name);
    if (
      binding !== null &&
      binding.kind === "import" &&
      !binding.references.some(
        (reference) => !reference.type && !reference.store,
      )
    ) {
      this.warn(
        ignores,
        node,
        "component_name_lowercase",
        `\`<${name}>\` will be treated as an HTML element unless it begins with a capital letter`,
      );
    }
  }

  /** The names the scripts' value imports declare. */
  private importNames(): Set<string> {
    if (this.imports !== undefined) return this.imports;
    const names = new Set<string>();
    for (const script of [this.ast.module, this.ast.instance]) {
      if (!script) continue;
      for (const statement of script.content.body) {
        if (
          statement.type !== "ImportDeclaration" ||
          statement.importKind === "type"
        ) {
          continue;
        }
        for (const specifier of statement.specifiers) {
          if (
            specifier.type !== "ImportSpecifier" ||
            specifier.importKind !== "type"
          ) {
            names.add(specifier.local.name);
          }
        }
      }
    }
    this.imports = names;
    return names;
  }

  private selfClosing(
    node: AST.RegularElement,
    ignores: ReadonlySet<string>,
  ): void {
    if (this.options.source.charCodeAt(node.end - 2) !== 47 /* / */) return;
    const name = node.name.replace(NAMESPACE_PREFIX, "");
    if (VOID.has(name) || SVG.has(name) || MATHML.has(name)) return;
    if (name.toLowerCase() === "!doctype") return;
    this.warn(
      ignores,
      node,
      "element_invalid_self_closing_tag",
      `Self-closing HTML tags for non-void elements are ambiguous — use \`<${node.name} ...></${node.name}>\` rather than \`<${node.name} ... />\``,
    );
  }

  /** An element's directives, in order. */
  private directives(node: Element, ignores: ReadonlySet<string>): void {
    let hasClass = false;
    let hasLet = false;
    for (const attribute of node.attributes) {
      // eslint-disable-next-line typescript/switch-exhaustiveness-check -- the other attributes have no such warning
      switch (attribute.type) {
        case "BindDirective":
          this.bindEachRest(attribute);
          break;
        case "OnDirective":
          this.warn(
            ignores,
            attribute,
            "event_directive_deprecated",
            eventMessage(attribute, isComponent(node)),
          );
          break;
        case "UseDirective":
          this.warn(
            ignores,
            attribute,
            "action_deprecated",
            "Actions (`use:`) are deprecated. Use attachments (`{@attach ...}`) instead",
          );
          break;
        case "ClassDirective":
          // One `class` attribute replaces them all.
          if (!hasClass) {
            this.warn(
              ignores,
              attribute,
              "class_directive_deprecated",
              "`class:` directives are deprecated. Use a `class` attribute with an object or array instead",
            );
          }
          hasClass = true;
          break;
        case "LetDirective":
          // One per slot; `<svelte:fragment>` has its own warning.
          if (!hasLet && node.type !== "SvelteFragment") {
            this.warn(
              ignores,
              attribute,
              "let_directive_deprecated",
              "`let:` directives are deprecated. Use snippet parameters instead",
            );
          }
          hasLet = true;
          break;
      }
    }
  }

  /** slot_attribute_deprecated: `slot="x"` on a component's child. */
  private slotAttribute(node: Element, ignores: ReadonlySet<string>): void {
    const parent = this.path.at(-2);
    if (
      !parent ||
      !isComponent(parent) ||
      node.attributes.some(({ type }) => type === "LetDirective")
    ) {
      return;
    }
    for (const attribute of node.attributes) {
      if (attribute.type !== "Attribute" || attribute.name !== "slot") continue;
      this.warn(
        ignores,
        attribute,
        "slot_attribute_deprecated",
        "Using the `slot` attribute to pass content to a component is deprecated. Use a `{#snippet ...}` block instead",
      );
    }
  }

  /**
   * `bind:value={rest.x}` where `rest` comes from `...rest` in an
   * `{#each}`'s context.
   */
  private bindEachRest(node: AST.BindDirective): void {
    if (this.restEaches.size === 0) return;
    let left: AST.SvelteNode = skipTypeWrappers(node.expression);
    if (left.type === "SequenceExpression") return;
    while (left.type === "MemberExpression") {
      left = skipTypeWrappers(left.object);
    }
    if (left.type !== "Identifier") return;
    const binding = this.resolve(left);
    if (
      binding === null ||
      binding.kind !== "each" ||
      binding.node === null ||
      binding.declaration.type !== "EachBlock"
    ) {
      return;
    }
    const { context } = binding.declaration;
    const ignores = this.restEaches.get(binding.declaration);
    if (
      ignores === undefined ||
      context === null ||
      !insideRest(context, binding.node)
    ) {
      return;
    }
    this.warn(
      ignores,
      binding.node,
      "bind_invalid_each_rest",
      `The rest operator (...) will create a new object and binding '${binding.node.name}' with the original object will not work`,
    );
  }

  // --- components ---

  /** svelte's `visit_component`, for the warnings it gives. */
  private component(
    node: AST.Component | AST.SvelteComponent | AST.SvelteSelf,
    ignores: ReadonlySet<string>,
  ): void {
    this.slotAttribute(node, ignores);
    for (const attribute of node.attributes) {
      if (attribute.type !== "Attribute") continue;
      if (this.runes) this.attributeQuoted(attribute, node, ignores);
      this.attributeName(attribute, ignores);
    }
    this.directives(node, ignores);
  }

  // --- blocks ---

  private blockEmpty(
    fragment: AST.Fragment | null | undefined,
    ignores: ReadonlySet<string>,
  ): void {
    if (fragment?.nodes.length !== 1) return;
    const [text] = fragment.nodes;
    if (text?.type === "Text" && text.raw.trim() === "") {
      this.warn(ignores, text, "block_empty", "Empty block");
    }
  }

  // --- names ---

  /** The binding svelte resolves `identifier` to, without type-only imports. */
  private resolve(identifier: Identifier): Binding | null {
    const scopes = this.options.scopes();
    const reference = scopes.referenceOf(identifier);
    const binding = reference?.binding ?? scopes.bindingOf(identifier);
    if (binding === null) return null;
    if (reference?.store) return null;
    if (!isTypeOnly(binding)) return binding;
    return valueBinding(binding.scope.parent, identifier.name);
  }

  /** The name and file name svelte's `svelte_self_deprecated` suggests. */
  private selfName(): [string, string] {
    const { filename } = this.options;
    if (filename === undefined || filename === "(unknown)") {
      return ["Self", "Self.svelte"];
    }
    const parts = filename.split(PATH_SEPARATOR);
    const basename = parts.pop() ?? filename;
    const folder = parts.at(-1);
    let name = basename.replace(".svelte", "");
    if (name === "index" && folder && folder !== "src") name = folder;
    name = name.charAt(0).toUpperCase() + name.slice(1);
    // compat: svelte 5.59.2 prefixes a `$` name with `_`, since `$` names
    // are its own (`$$props`, `$$index`).
    return [this.generate(name.replace(/^\$/, "_$")), basename];
  }

  /**
   * svelte's `Scope#generate` for the component's name, before anything else
   * is generated.
   */
  private generate(preferred: string): string {
    const base = preferred
      .replace(NOT_IDENTIFIER, "_")
      .replace(LEADING_DIGIT, "_");
    const taken = this.options.scopes().names();
    let name = base;
    let n = 1;
    // It starts with a capital or `_`, so it is never a reserved word.
    while (taken.has(name)) name = `${base}_${n++}`;
    return name;
  }
}

const isComponent = (node: Node): boolean =>
  node.type === "Component" ||
  node.type === "SvelteComponent" ||
  node.type === "SvelteSelf";

function eventMessage(node: AST.OnDirective, onComponent: boolean): string {
  const { name, modifiers, expression } = node;
  const listens = `Using \`on:${name}\` to listen to the ${name} event is deprecated. Use`;
  const forwards = `Using \`on:${name}\` to forward events is deprecated.`;
  const capture = modifiers.includes("capture");
  const passive = modifiers.includes("passive");
  if (
    passive ||
    modifiers.includes("nonpassive") ||
    (PASSIVE_EVENTS.has(name) && modifiers.includes("preventDefault"))
  ) {
    const options = `{ passive: ${passive}${capture ? ", capture: true" : ""} }`;
    return expression
      ? `${listens} \`on\` from \`svelte/events\` with \`${options}\` instead`
      : `${forwards} Pass a callback prop to \`on\` from \`svelte/events\` with \`${options}\` instead`;
  }
  if (expression && onComponent) {
    return `Using \`on:${name}\` to listen to component events is deprecated. Use a callback prop instead`;
  }
  const attribute = `on${name}${capture ? "capture" : ""}`;
  return expression
    ? `${listens} the event attribute \`${attribute}\` instead`
    : `${forwards} Accept and forward a callback prop such as \`${attribute}\` instead`;
}

/** The expression of `{x}` or `"{x}"`; `null` for any other value. */
function expressionOf(attribute: AST.Attribute): Expression | null {
  const { value } = attribute;
  if (value === true) return null;
  if (!Array.isArray(value)) return value.expression;
  if (value.length === 1 && value[0]?.type === "ExpressionTag") {
    return value[0].expression;
  }
  return null;
}

/** svelte's `is_custom_element_node`. */
function isCustomElement(node: AST.RegularElement): boolean {
  return (
    node.name.includes("-") ||
    node.attributes.some(
      (attribute) => attribute.type === "Attribute" && attribute.name === "is",
    )
  );
}

/** Whether a binding is a type-only import, which svelte drops. */
function isTypeOnly(binding: Binding): boolean {
  return (
    binding.kind === "import" &&
    ((binding.initial?.type === "ImportDeclaration" &&
      binding.initial.importKind === "type") ||
      (binding.declaration.type === "ImportSpecifier" &&
        binding.declaration.importKind === "type"))
  );
}

/** `scope.get(name)`, past type-only imports. */
function valueBinding(scope: Scope | null, name: string): Binding | null {
  for (let at = scope; at !== null; at = at.parent) {
    const binding = at.declarations.get(name);
    if (binding !== undefined && !isTypeOnly(binding)) return binding;
  }
  return null;
}

function hasRest(pattern: Pattern): boolean {
  switch (pattern.type) {
    case "RestElement":
      return true;
    case "ObjectPattern":
      return pattern.properties.some((property) =>
        property.type === "RestElement" ? true : hasRest(property.value),
      );
    case "ArrayPattern":
      return pattern.elements.some(
        (element) => element !== null && hasRest(element),
      );
    case "AssignmentPattern":
      return hasRest(pattern.left);
    default:
      return false;
  }
}

/** Whether `id` is declared under a `...rest` in `pattern`. */
function insideRest(pattern: Pattern, id: Identifier): boolean {
  switch (pattern.type) {
    case "RestElement":
      return id.start >= pattern.start && id.end <= pattern.end;
    case "ObjectPattern":
      return pattern.properties.some((property) =>
        insideRest(
          property.type === "RestElement" ? property : property.value,
          id,
        ),
      );
    case "ArrayPattern":
      return pattern.elements.some(
        (element) => element !== null && insideRest(element, id),
      );
    case "AssignmentPattern":
      return insideRest(pattern.left, id);
    default:
      return false;
  }
}
