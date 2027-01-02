// A port of svelte's a11y checks (src/compiler/phases/2-analyze/visitors/
// shared/a11y/index.js), which svelte runs on every element as it
// analyzes a component, with its `svelte-ignore` handling from
// phases/2-analyze/index.js and utils/extract_svelte_ignore.js. The tables
// in `a11y-data.ts` and the messages in `a11y-messages.ts` are generated
// from svelte's sources. svelte is MIT licensed.
import {
  a11yDistractingElements,
  a11yElements,
  a11yInteractiveElementToNoninteractiveRoleExceptions,
  a11yInteractiveHandlers,
  a11yLabelable,
  a11yNestedImplicitSemantics,
  a11yNonInteractiveElementToInteractiveRoleExceptions,
  a11yRecommendedInteractiveHandlers,
  a11yRequiredAttributes,
  addressTypeTokens as addressTypeTokensData,
  ariaProperties as ariaPropertiesData,
  autofillContactFieldNameTokens as autofillContactFieldNameTokensData,
  autofillFieldNameTokens as autofillFieldNameTokensData,
  contactTypeTokens as contactTypeTokensData,
  globalAriaProperties as globalAriaPropertiesData,
  inputTypeToImplicitRole as inputTypeToImplicitRoleData,
  inputTypeToNativeRoles as inputTypeToNativeRolesData,
  invisibleElements as invisibleElementsData,
  menuitemTypeToImplicitRole as menuitemTypeToImplicitRoleData,
  presentationRoles as presentationRolesData,
  roles as rolesData,
} from "./a11y-data";
import { fuzzymatch } from "./a11y-fuzzymatch";
import {
  a11y_accesskey,
  a11y_aria_activedescendant_has_tabindex,
  a11y_aria_attributes,
  a11y_autocomplete_valid,
  a11y_autofocus,
  a11y_autoplay,
  a11y_click_events_have_key_events,
  a11y_consider_explicit_label,
  a11y_distracting_elements,
  a11y_figcaption_index,
  a11y_figcaption_parent,
  a11y_hidden,
  a11y_img_redundant_alt,
  a11y_incorrect_aria_attribute_type,
  a11y_incorrect_aria_attribute_type_boolean,
  a11y_incorrect_aria_attribute_type_idlist,
  a11y_incorrect_aria_attribute_type_integer,
  a11y_incorrect_aria_attribute_type_token,
  a11y_incorrect_aria_attribute_type_tokenlist,
  a11y_incorrect_aria_attribute_type_tristate,
  a11y_interactive_supports_focus,
  a11y_invalid_attribute,
  a11y_label_has_associated_control,
  a11y_media_has_caption,
  a11y_misplaced_role,
  a11y_misplaced_scope,
  a11y_missing_attribute,
  a11y_missing_content,
  a11y_mouse_events_have_key_events,
  a11y_no_abstract_role,
  a11y_no_interactive_element_to_noninteractive_role,
  a11y_no_noninteractive_element_interactions,
  a11y_no_noninteractive_element_to_interactive_role,
  a11y_no_noninteractive_tabindex,
  a11y_no_redundant_roles,
  a11y_no_static_element_interactions,
  a11y_positive_tabindex,
  a11y_role_has_required_aria_props,
  a11y_role_supports_aria_props,
  a11y_role_supports_aria_props_implicit,
  a11y_svg_img_missing_name,
  a11y_unknown_aria_attribute,
  a11y_unknown_role,
} from "./a11y-messages";
import type { ElementVisitor } from "./markup-walk";
import type { ReadStatic } from "./static-value";
import type { Expression } from "./types/estree";
import type { AST } from "./types/svelte-ast";
import { forEachChild, markupVisitorKeys } from "./walk";

/**
 * A warning svelte's compiler would give for the
 * component's accessibility.
 */
export interface A11yWarning {
  /** svelte's code, such as `"a11y_missing_attribute"`. */
  code: string;
  /**
   * svelte's message: the reason, a line break, and the link to the
   * warning's docs.
   */
  message: string;
  start: number;
  end: number;
}

type Element = AST.RegularElement | AST.SvelteElement;
// svelte-ast's node union, so a check of `type` narrows it.
type Node = AST.SvelteNode;
interface ElementSemantics {
  readonly role?: string;
  /** Given only when the role doesn't decide it. */
  readonly kind?: "interactive" | "non-interactive" | "static";
}
interface Role {
  readonly kind?: "abstract" | "interactive" | "non-interactive";
  /** The aria-* attributes it supports besides the global ones. */
  readonly props: readonly string[];
  readonly required_props?: readonly string[];
  readonly prohibited_props?: readonly string[];
  /** `false` if it doesn't support the global ones. */
  readonly global?: false;
}

// The tables keyed by names from the markup are Maps, so a name such as
// `constructor` finds nothing rather than what Object.prototype holds.
const toMap = <T>(
  record: Readonly<Record<string, T>>,
): ReadonlyMap<string, T> => new Map(Object.entries(record));

const distractingElements: ReadonlySet<string> = new Set(
  a11yDistractingElements,
);
const elements: ReadonlyMap<string, ElementSemantics> = toMap(a11yElements);
const toNoninteractiveRoleExceptions: ReadonlyMap<string, readonly string[]> =
  toMap(a11yInteractiveElementToNoninteractiveRoleExceptions);
const interactiveHandlers: ReadonlySet<string> = new Set(
  a11yInteractiveHandlers,
);
const labelable: readonly string[] = a11yLabelable;
const nestedImplicitSemantics: ReadonlyMap<string, string> = toMap(
  a11yNestedImplicitSemantics,
);
const toInteractiveRoleExceptions: ReadonlyMap<string, readonly string[]> =
  toMap(a11yNonInteractiveElementToInteractiveRoleExceptions);
const recommendedInteractiveHandlers: ReadonlySet<string> = new Set(
  a11yRecommendedInteractiveHandlers,
);
const requiredAttributes: ReadonlyMap<string, readonly string[]> = toMap(
  a11yRequiredAttributes,
);
const addressTypeTokens: readonly string[] = addressTypeTokensData;
const ariaProperties: ReadonlyMap<
  string,
  { readonly type: string; readonly values?: readonly string[] }
> = toMap(ariaPropertiesData);
// `fuzzymatch` keeps the order of svelte's tables.
const ariaAttributes: readonly string[] = [...ariaProperties.keys()].map(
  (name) => name.slice("aria-".length),
);
const autofillContactFieldNameTokens: readonly string[] =
  autofillContactFieldNameTokensData;
const autofillFieldNameTokens: readonly string[] = autofillFieldNameTokensData;
const contactTypeTokens: readonly string[] = contactTypeTokensData;
const globalAriaProperties: ReadonlySet<string> = new Set(
  globalAriaPropertiesData,
);
const inputTypeToImplicitRole: ReadonlyMap<string, string> = toMap(
  inputTypeToImplicitRoleData,
);
const inputTypeToNativeRoles: ReadonlyMap<string, readonly string[]> = toMap(
  inputTypeToNativeRolesData,
);
const invisibleElements: ReadonlySet<string> = new Set(invisibleElementsData);
const menuitemTypeToImplicitRole: ReadonlyMap<string, string> = toMap(
  menuitemTypeToImplicitRoleData,
);
const presentationRoles: ReadonlySet<string> = new Set(presentationRolesData);
const roles: ReadonlyMap<string, Role> = toMap(rolesData);
const roleNames: readonly string[] = [...roles.keys()];

const HEADING_TAGS = /^h[1-6]$/;
const JS_PREFIX = /^\W*javascript:/i;
const NOT_WHITESPACE = /[^ \t\r\n]/;
const REDUNDANT_IMG_ALT = /\b(image|picture|photo)\b/i;
const STARTS_WITH_VOWEL = /^[aeiou]/;
const WHITESPACES = /\s+/;
const WHITESPACES_STRICT = /[ \t\n\r\f]+/g;
const UPPERCASE = /[A-Z]/g;
const NAMING_ATTRIBUTES = ["aria-label", "aria-labelledby", "title"];
const IMG_NAMES = new Set(["alt", "aria-label", "aria-labelledby"]);
const SECTIONING_TAGS = new Set(["article", "aside", "nav", "section"]);
const CONTENT_EDITABLE_BINDINGS = ["textContent", "innerHTML", "innerText"];

/**
 * The a11y checks as the markup walk's element visitor, each warning not
 * ignored where it's found added to `warnings`.
 */
export function a11yChecks(
  warnings: A11yWarning[],
  readStatic: ReadStatic,
): ElementVisitor {
  return (node, ancestors, ignores) => {
    checkElement(node, ancestors, readStatic, (at, code, message) => {
      if (!ignores.has(code))
        warnings.push({ code, message, start: at.start, end: at.end });
    });
  };
}

// Whether `autoplay` or `muted` may be on in the browser, since a value
// svelte can't tell counts.
function mediaAttribute(
  node: Element,
  name: "autoplay" | "muted",
  readStatic: ReadStatic,
): boolean {
  return node.attributes.some((attribute) => {
    if (attribute.type === "BindDirective") return attribute.name === name;
    if (
      attribute.type !== "Attribute" ||
      attribute.name.toLowerCase() !== name
    ) {
      return false;
    }
    const expression = attributeExpression(attribute);
    if (expression !== null) {
      const known = readStatic(expression);
      return known === null || Boolean(known.value);
    }
    // svelte sets `muted` as a property, so `muted=""` is off.
    return attribute.name !== "muted" || staticValue(attribute) !== "";
  });
}

function attributeExpression(attribute: AST.Attribute): Expression | null {
  const { value } = attribute;
  const tag = Array.isArray(value)
    ? value.length === 1
      ? value[0]
      : undefined
    : value;
  return tag !== true && tag?.type === "ExpressionTag" ? tag.expression : null;
}

// `null` if svelte can't tell, since a dynamic value may be true.
function ariaHiddenValue(
  attribute: AST.Attribute | undefined,
  readStatic: ReadStatic,
): boolean | null {
  if (!attribute) return false;
  const expression = attributeExpression(attribute);
  if (expression !== null) {
    const known = readStatic(expression);
    return known && (known.value === true || known.value === "true");
  }
  const value = staticValue(attribute);
  return value === null ? null : value === true || value === "true";
}

function isInert(
  attribute: AST.Attribute | undefined,
  readStatic: ReadStatic,
): boolean {
  if (!attribute) return false;
  const expression = attributeExpression(attribute);
  return expression === null
    ? staticValue(attribute) !== null
    : Boolean(readStatic(expression)?.value);
}

// A dynamic value counts, since it may have a name when it runs.
function mayName(attribute: AST.Attribute | undefined): boolean {
  if (!attribute) return false;
  const value = staticValue(attribute);
  return value === null || (value !== true && NOT_WHITESPACE.test(value));
}

type Warn = (
  at: { start: number; end: number },
  code: string,
  message: string,
) => void;

function checkElement(
  node: Element,
  path: readonly AST.SvelteNode[],
  readStatic: ReadStatic,
  warn: Warn,
): void {
  const attributeMap = new Map<string, AST.Attribute>();
  const handlers = new Set<string>();
  const isDynamicElement = node.type === "SvelteElement";
  let hasSpread = false;
  let hasContenteditableAttr = false;
  let hasContenteditableBinding = false;

  for (const attribute of node.attributes) {
    switch (attribute.type) {
      case "Attribute":
        if (isEventAttribute(attribute)) {
          handlers.add(eventName(attribute.name));
        } else {
          attributeMap.set(attribute.name, attribute);
          if (attribute.name === "contenteditable")
            hasContenteditableAttr = true;
        }
        break;
      case "SpreadAttribute":
        hasSpread = true;
        break;
      case "BindDirective":
        if (CONTENT_EDITABLE_BINDINGS.includes(attribute.name))
          hasContenteditableBinding = true;
        break;
      case "OnDirective":
        handlers.add(attribute.name);
        break;
    }
  }

  const hasAriaLabel =
    attributeMap.has("aria-label") || attributeMap.has("aria-labelledby");
  const isLabelled = hasAriaLabel || attributeMap.has("title");

  const semantics = elements.get(node.name);
  const kind = semantics?.kind ?? kindOf(semantics?.role);
  const isInteractive =
    kind === "interactive" ||
    ((node.name === "a" || node.name === "area") && attributeMap.has("href"));
  const isNonInteractive =
    kind === "non-interactive" || (node.name === "section" && hasAriaLabel);
  const isStatic = !isInteractive && !isNonInteractive;
  let role: AST.Attribute | undefined;

  for (const attribute of node.attributes) {
    if (attribute.type !== "Attribute") continue;
    const name = attribute.name.toLowerCase();
    if (name.startsWith("aria-")) {
      if (invisibleElements.has(node.name)) {
        warn(
          attribute,
          "a11y_aria_attributes",
          a11y_aria_attributes(node.name),
        );
      }
      const schema = ariaProperties.get(name);
      if (schema === undefined) {
        const type = name.slice("aria-".length);
        const match = fuzzymatch(type, ariaAttributes);
        warn(
          attribute,
          "a11y_unknown_aria_attribute",
          a11y_unknown_aria_attribute(type, match ?? undefined),
        );
      }
      if (name === "aria-hidden" && HEADING_TAGS.test(node.name)) {
        warn(attribute, "a11y_hidden", a11y_hidden(node.name));
      }
      if (schema !== undefined) {
        const value = staticValue(attribute);
        validateAriaAttributeValue(attribute, name, schema, value, warn);
      }
      if (
        name === "aria-activedescendant" &&
        !isDynamicElement &&
        !isInteractive &&
        !attributeMap.has("tabindex") &&
        !hasSpread
      ) {
        warn(
          attribute,
          "a11y_aria_activedescendant_has_tabindex",
          a11y_aria_activedescendant_has_tabindex(),
        );
      }
    }

    switch (name) {
      case "role": {
        role = attribute;
        if (invisibleElements.has(node.name)) {
          warn(
            attribute,
            "a11y_misplaced_role",
            a11y_misplaced_role(node.name),
          );
        }
        const value = staticValue(attribute);
        if (typeof value !== "string") break;
        const implicit =
          node.name === "img"
            ? implicitImgRole(node, attributeMap)
            : implicitRole(node.name, attributeMap);
        for (const currentRole of roleTokens(value)) {
          const definition = roles.get(currentRole);
          if (definition?.kind === "abstract") {
            warn(
              attribute,
              "a11y_no_abstract_role",
              a11y_no_abstract_role(currentRole),
            );
          } else if (currentRole && !definition) {
            const match = fuzzymatch(currentRole, roleNames);
            warn(
              attribute,
              "a11y_unknown_role",
              a11y_unknown_role(currentRole, match ?? undefined),
            );
          }
          if (
            (currentRole === implicit ||
              (implicit === "presentation" &&
                isPresentationRole(currentRole))) &&
            // `<ul role="list">` brings back the semantics `list-style: none` removes.
            !["ul", "ol", "li", "menu"].includes(node.name) &&
            // `<a>` and `<area>` without `href` have no role of link.
            !(
              (node.name === "a" || node.name === "area") &&
              !attributeMap.has("href")
            ) &&
            // An unnamed `<aside>` in sectioning content isn't complementary.
            !(
              node.name === "aside" &&
              !NAMING_ATTRIBUTES.some((n) => mayName(attributeMap.get(n))) &&
              path.some(
                (parent) =>
                  parent.type === "SvelteElement" ||
                  (parent.type === "RegularElement" &&
                    SECTIONING_TAGS.has(parent.name)),
              )
            )
          ) {
            warn(
              attribute,
              "a11y_no_redundant_roles",
              a11y_no_redundant_roles(currentRole),
            );
          }
          // A footer's or header's role is redundant unless it's in a section or
          // an article.
          if (
            !isParent(path, ["section", "article"]) &&
            currentRole === nestedImplicitSemantics.get(node.name)
          ) {
            warn(
              attribute,
              "a11y_no_redundant_roles",
              a11y_no_redundant_roles(currentRole),
            );
          }
          const required = definition?.required_props;
          if (
            required &&
            !isDynamicElement &&
            !hasSpread &&
            !isSemanticRoleElement(currentRole, node.name, attributeMap) &&
            required.some((prop) => !attributeMap.has(prop))
          ) {
            warn(
              attribute,
              "a11y_role_has_required_aria_props",
              a11y_role_has_required_aria_props(
                currentRole,
                list(
                  required.map((v) => `"${v}"`),
                  "and",
                ),
              ),
            );
          }
          if (
            !hasSpread &&
            !hasDisabledAttribute(attributeMap) &&
            !isHiddenFromScreenReader(node.name, attributeMap) &&
            definition?.kind === "interactive" &&
            isStatic &&
            !attributeMap.get("tabindex") &&
            [...handlers].some((handler) => interactiveHandlers.has(handler))
          ) {
            warn(
              node,
              "a11y_interactive_supports_focus",
              a11y_interactive_supports_focus(currentRole),
            );
          }
          if (
            !hasSpread &&
            isInteractive &&
            definition?.kind === "non-interactive" &&
            !toNoninteractiveRoleExceptions
              .get(node.name)
              ?.includes(currentRole)
          ) {
            warn(
              node,
              "a11y_no_interactive_element_to_noninteractive_role",
              a11y_no_interactive_element_to_noninteractive_role(
                node.name,
                currentRole,
              ),
            );
          }
          if (
            !hasSpread &&
            isNonInteractive &&
            definition?.kind === "interactive" &&
            !toInteractiveRoleExceptions.get(node.name)?.includes(currentRole)
          ) {
            warn(
              node,
              "a11y_no_noninteractive_element_to_interactive_role",
              a11y_no_noninteractive_element_to_interactive_role(
                node.name,
                currentRole,
              ),
            );
          }
        }
        break;
      }
      case "accesskey":
        warn(attribute, "a11y_accesskey", a11y_accesskey());
        break;
      case "autofocus":
        if (node.name !== "dialog" && !isParent(path, ["dialog"])) {
          warn(attribute, "a11y_autofocus", a11y_autofocus());
        }
        break;
      case "scope":
        if (!isDynamicElement && node.name !== "th") {
          warn(attribute, "a11y_misplaced_scope", a11y_misplaced_scope());
        }
        break;
      case "tabindex": {
        const value = staticValue(attribute);
        if (!Number.isNaN(Number(value)) && Number(value) > 0) {
          warn(attribute, "a11y_positive_tabindex", a11y_positive_tabindex());
        }
        break;
      }
    }
  }

  const roleStaticValue = effectiveRole(staticTextValue(role));
  const roleKind = kindOf(roleStaticValue);

  if (handlers.has("click")) {
    const isNonPresentationRole =
      roleStaticValue !== null && !isPresentationRole(roleStaticValue);
    if (
      !isDynamicElement &&
      !isHiddenFromScreenReader(node.name, attributeMap) &&
      (!role || isNonPresentationRole) &&
      !isInteractive &&
      !hasSpread &&
      !(
        handlers.has("keydown") ||
        handlers.has("keyup") ||
        handlers.has("keypress")
      )
    ) {
      warn(
        node,
        "a11y_click_events_have_key_events",
        a11y_click_events_have_key_events(node.name),
      );
    }
  }

  // A spread could supply a role, so svelte infers none.
  const roleValue =
    role || hasSpread ? roleStaticValue : implicitRole(node.name, attributeMap);

  if (!isDynamicElement && !isInteractive && roleKind !== "interactive") {
    const tabIndex = attributeMap.get("tabindex");
    const tabIndexValue = staticTextValue(tabIndex);
    if (tabIndex && (tabIndexValue === null || Number(tabIndexValue) >= 0)) {
      warn(
        node,
        "a11y_no_noninteractive_tabindex",
        a11y_no_noninteractive_tabindex(),
      );
    }
  }

  const definition = roleValue ? roles.get(roleValue) : undefined;
  if (roleValue && definition) {
    for (const attr of attributeMap.values()) {
      const name = attr.name.toLowerCase();
      if (!ariaProperties.has(name) || supportsProperty(definition, name)) {
        continue;
      }
      if (role === undefined) {
        warn(
          attr,
          "a11y_role_supports_aria_props_implicit",
          a11y_role_supports_aria_props_implicit(
            attr.name,
            roleValue,
            node.name,
          ),
        );
      } else {
        warn(
          attr,
          "a11y_role_supports_aria_props",
          a11y_role_supports_aria_props(attr.name, roleValue),
        );
      }
    }
  }

  if (
    !hasSpread &&
    !hasContenteditableAttr &&
    !isHiddenFromScreenReader(node.name, attributeMap) &&
    !isPresentationRole(roleStaticValue) &&
    ((!isInteractive && roleKind === "non-interactive") ||
      (isNonInteractive && !role)) &&
    [...handlers].some((handler) => recommendedInteractiveHandlers.has(handler))
  ) {
    warn(
      node,
      "a11y_no_noninteractive_element_interactions",
      a11y_no_noninteractive_element_interactions(node.name),
    );
  }

  if (
    !hasSpread &&
    (!role || roleStaticValue !== null) &&
    !isHiddenFromScreenReader(node.name, attributeMap) &&
    isStatic &&
    roleKind === undefined
  ) {
    const interactive = [...handlers].filter((handler) =>
      interactiveHandlers.has(handler),
    );
    if (interactive.length > 0) {
      warn(
        node,
        "a11y_no_static_element_interactions",
        a11y_no_static_element_interactions(node.name, list(interactive)),
      );
    }
  }

  // `focus` and `blur` don't bubble, so `focusin` and `focusout` count too.
  if (
    !hasSpread &&
    handlers.has("mouseover") &&
    !handlers.has("focus") &&
    !handlers.has("focusin")
  ) {
    warn(
      node,
      "a11y_mouse_events_have_key_events",
      a11y_mouse_events_have_key_events("mouseover", "focus"),
    );
  }
  if (
    !hasSpread &&
    handlers.has("mouseout") &&
    !handlers.has("blur") &&
    !handlers.has("focusout")
  ) {
    warn(
      node,
      "a11y_mouse_events_have_key_events",
      a11y_mouse_events_have_key_events("mouseout", "blur"),
    );
  }

  switch (node.name) {
    case "a":
    case "button": {
      const isHidden =
        // A bare `aria-hidden` doesn't count, as svelte has it.
        (attributeMap.get("aria-hidden")?.value !== true &&
          ariaHiddenValue(attributeMap.get("aria-hidden"), readStatic) ===
            true) ||
        isInert(attributeMap.get("inert"), readStatic);
      if (!hasSpread && !isHidden && !isLabelled && !hasContent(node)) {
        warn(
          node,
          "a11y_consider_explicit_label",
          a11y_consider_explicit_label(),
        );
      }
      if (node.name === "button") break;
      const href = attributeMap.get("href") ?? attributeMap.get("xlink:href");
      if (href) {
        const hrefValue = staticTextValue(href);
        if (
          hrefValue !== null &&
          (hrefValue === "" || hrefValue === "#" || JS_PREFIX.test(hrefValue))
        ) {
          warn(
            href,
            "a11y_invalid_attribute",
            a11y_invalid_attribute(hrefValue, href.name),
          );
        }
      } else if (!hasSpread) {
        // A dynamic one counts, since it may have a value.
        const has = (name: string) =>
          attributeMap.has(name) && staticValue(attributeMap.get(name)) !== "";
        const ariaDisabled = staticValue(attributeMap.get("aria-disabled"));
        if (!has("id") && !has("name") && ariaDisabled !== "true")
          warnMissingAttribute(node, ["href"], warn);
      }
      break;
    }
    case "input": {
      const type = attributeMap.get("type");
      const typeValue = staticTextValue(type);
      if (typeValue === "image" && !hasSpread) {
        const required = ["alt", "aria-label", "aria-labelledby"];
        if (!required.some((name) => attributeMap.has(name))) {
          warnMissingAttribute(node, required, warn, 'input type="image"');
        }
      }
      const autocomplete = attributeMap.get("autocomplete");
      if (type && autocomplete) {
        const value = staticValue(autocomplete);
        if (!isValidAutocomplete(value)) {
          warn(
            autocomplete,
            "a11y_autocomplete_valid",
            a11y_autocomplete_valid(String(value), typeValue ?? "..."),
          );
        }
      }
      break;
    }
    case "img": {
      const altAttribute = attributeMap.get("alt");
      const alt = staticTextValue(altAttribute);
      const ariaHidden = staticValue(attributeMap.get("aria-hidden"));
      if (
        altAttribute &&
        alt &&
        ariaHidden !== true &&
        ariaHidden !== "true" &&
        !hasSpread &&
        REDUNDANT_IMG_ALT.test(alt)
      ) {
        warn(altAttribute, "a11y_img_redundant_alt", a11y_img_redundant_alt());
      }
      break;
    }
    case "label":
      if (!hasSpread && !attributeMap.has("for") && !hasInputChild(node)) {
        warn(
          node,
          "a11y_label_has_associated_control",
          a11y_label_has_associated_control(),
        );
      }
      break;
    case "audio":
    case "video": {
      if (
        !hasSpread &&
        mediaAttribute(node, "autoplay", readStatic) &&
        !mediaAttribute(node, "muted", readStatic)
      ) {
        warn(node, "a11y_autoplay", a11y_autoplay(node.name));
      }
      if (node.name === "audio") break;
      const ariaHidden = attributeMap.get("aria-hidden");
      const hidden = ariaHidden && staticValue(ariaHidden);
      if (attributeMap.has("muted") || hidden === "true" || hasSpread) return;
      // A `<video>` without `src` could play a MediaStream.
      if (!attributeMap.has("src")) return;
      const hasCaption = node.fragment.nodes.some(
        (child) =>
          child.type === "RegularElement" &&
          child.name === "track" &&
          child.attributes.some(
            (a) =>
              a.type === "SpreadAttribute" ||
              (a.type === "Attribute" &&
                a.name === "kind" &&
                String(staticValue(a)).toLowerCase() === "captions"),
          ),
      );
      if (!hasCaption)
        warn(node, "a11y_media_has_caption", a11y_media_has_caption());
      break;
    }
    case "svg":
      if (
        roleStaticValue === "img" &&
        !hasSpread &&
        !hasAriaLabel &&
        ariaHiddenValue(attributeMap.get("aria-hidden"), readStatic) ===
          false &&
        !hasSvgTitle(node.fragment)
      ) {
        warn(node, "a11y_svg_img_missing_name", a11y_svg_img_missing_name());
      }
      break;
    case "figcaption":
      if (!isParent(path, ["figure"]))
        warn(node, "a11y_figcaption_parent", a11y_figcaption_parent());
      break;
    case "figure": {
      const children = node.fragment.nodes.filter((child) => {
        if (child.type === "Comment") return false;
        if (child.type === "Text") return NOT_WHITESPACE.test(child.data);
        return true;
      });
      const index = children.findIndex(
        (child) =>
          child.type === "RegularElement" && child.name === "figcaption",
      );
      const figcaption = children[index];
      if (figcaption && index !== 0 && index !== children.length - 1) {
        warn(figcaption, "a11y_figcaption_index", a11y_figcaption_index());
      }
      break;
    }
  }

  if (!hasSpread && node.name !== "a") {
    const required = requiredAttributes.get(node.name);
    if (required && !required.some((name) => attributeMap.has(name))) {
      warnMissingAttribute(node, [...required], warn);
    }
  }

  if (distractingElements.has(node.name)) {
    warn(
      node,
      "a11y_distracting_elements",
      a11y_distracting_elements(node.name),
    );
  }

  if (
    !hasSpread &&
    !isLabelled &&
    !hasContenteditableBinding &&
    HEADING_TAGS.test(node.name) &&
    !hasContent(node)
  ) {
    warn(node, "a11y_missing_content", a11y_missing_content(node.name));
  }
}

function isEventAttribute(attribute: AST.Attribute): boolean {
  const { value } = attribute;
  const expression =
    (value !== true && !Array.isArray(value)) ||
    (Array.isArray(value) &&
      value.length === 1 &&
      value[0]?.type === "ExpressionTag");
  return expression && attribute.name.startsWith("on");
}

function list(strings: readonly string[], conjunction = "or"): string {
  if (strings.length === 1) return strings[0] ?? "";
  if (strings.length === 2) return `${strings[0]} ${conjunction} ${strings[1]}`;
  return `${strings.slice(0, -1).join(", ")} ${conjunction} ${strings[strings.length - 1]}`;
}

const isPresentationRole = (role: string | null | undefined) =>
  role != null && presentationRoles.has(role);
const kindOf = (role: string | null | undefined) =>
  role == null ? undefined : roles.get(role)?.kind;

function supportsProperty(role: Role, name: string): boolean {
  if (role.prohibited_props?.includes(name)) return false;
  return (
    (role.global !== false && globalAriaProperties.has(name)) ||
    role.props.includes(name)
  );
}

// compat: svelte checks `onclickcapture` as a `click` handler.
function eventName(attribute: string): string {
  const name = attribute.slice("on".length);
  const captures =
    name.endsWith("capture") &&
    name !== "gotpointercapture" &&
    name !== "lostpointercapture";
  return captures ? name.slice(0, -"capture".length) : name;
}

function isHiddenFromScreenReader(
  tagName: string,
  attributeMap: Map<string, AST.Attribute>,
): boolean {
  if (tagName === "input" && staticValue(attributeMap.get("type")) === "hidden")
    return true;
  const ariaHidden = attributeMap.get("aria-hidden");
  if (!ariaHidden) return false;
  const value = staticValue(ariaHidden);
  if (value === null) return true;
  return value === true || value === "true";
}

function hasDisabledAttribute(
  attributeMap: Map<string, AST.Attribute>,
): boolean {
  if (staticValue(attributeMap.get("disabled"))) return true;
  const ariaDisabled = attributeMap.get("aria-disabled");
  return ariaDisabled != null && staticValue(ariaDisabled) === "true";
}

function isSemanticRoleElement(
  role: string,
  tagName: string,
  attributeMap: Map<string, AST.Attribute>,
): boolean {
  if (tagName === "input") {
    const type = staticValue(attributeMap.get("type"));
    return (
      typeof type === "string" &&
      (inputTypeToNativeRoles.get(type)?.includes(role) ?? false)
    );
  }
  if (tagName === "select") return role === "combobox";
  return role === elements.get(tagName)?.role;
}

function isValidAutocomplete(autocomplete: string | true | null): boolean {
  if (autocomplete === true) return false;
  // A dynamic value.
  if (!autocomplete) return true;
  const tokens = autocomplete.trim().toLowerCase().split(WHITESPACES);
  if (typeof tokens[0] === "string" && tokens[0].startsWith("section-"))
    tokens.shift();
  if (addressTypeTokens.includes(tokens[0] ?? "")) tokens.shift();
  if (autofillFieldNameTokens.includes(tokens[0] ?? "")) {
    tokens.shift();
  } else {
    if (contactTypeTokens.includes(tokens[0] ?? "")) tokens.shift();
    if (autofillContactFieldNameTokens.includes(tokens[0] ?? ""))
      tokens.shift();
    else return false;
  }
  if (tokens[0] === "webauthn") tokens.shift();
  return tokens.length === 0;
}

function implicitRole(
  name: string,
  attributeMap: Map<string, AST.Attribute>,
): string | undefined {
  if (name === "menuitem") {
    const type = staticTextValue(attributeMap.get("type"));
    return type ? menuitemTypeToImplicitRole.get(type) : undefined;
  }
  if (name === "input") {
    const type = staticTextValue(attributeMap.get("type"));
    if (!type) return undefined;
    const role = inputTypeToImplicitRole.get(type);
    // A text field with a `list` is a combobox.
    if (
      (role === "textbox" || role === "searchbox") &&
      attributeMap.has("list")
    )
      return "combobox";
    return role;
  }
  return elements.get(name)?.role;
}

// An `<img>` with an `alt` and no name is presentational. The last spread
// or name decides, since a spread may name it or take its name away.
function implicitImgRole(
  node: Element,
  attributeMap: Map<string, AST.Attribute>,
): string | undefined {
  const last = node.attributes.findLast(
    (attribute) =>
      attribute.type === "SpreadAttribute" ||
      (attribute.type === "Attribute" &&
        IMG_NAMES.has(attribute.name) &&
        mayName(attribute)),
  );
  if (last?.type === "SpreadAttribute") return undefined;
  if (!last && attributeMap.has("alt")) return "presentation";
  return implicitRole("img", attributeMap);
}

/**
 * Role tokens are split on ASCII whitespace and compared
 * ASCII case-insensitively.
 */
function roleTokens(value: string): string[] {
  return value
    .replace(UPPERCASE, (char) => char.toLowerCase())
    .split(WHITESPACES_STRICT);
}

/**
 * The first known, non-abstract role of a `role` that lists fallbacks, or
 * the whole value if none is, so an unknown role keeps its warnings.
 */
function effectiveRole(value: string | null): string | null {
  if (value === null) return null;
  return (
    roleTokens(value).find(
      (role) => roles.has(role) && kindOf(role) !== "abstract",
    ) ?? value
  );
}

function staticTextValue(attribute: AST.Attribute | undefined): string | null {
  const value = staticValue(attribute);
  return value === true ? null : value;
}

function staticValue(
  attribute: AST.Attribute | undefined,
): string | true | null {
  if (!attribute) return null;
  if (attribute.value === true) return true;
  const { value } = attribute;
  if (Array.isArray(value) && value.length === 1 && value[0]?.type === "Text")
    return value[0].data;
  return null;
}

function hasContent(element: Element): boolean {
  for (const node of element.fragment.nodes) {
    if (node.type === "Text" && node.data.trim() === "") continue;
    if (node.type === "RegularElement" || node.type === "SvelteElement") {
      if (
        node.attributes.some(
          (a) => a.type === "Attribute" && a.name === "popover",
        )
      )
        continue;
      if (
        node.name === "img" &&
        node.attributes.some((a) => a.type === "Attribute" && a.name === "alt")
      )
        return true;
      if (node.name === "selectedcontent") return true;
      if (!hasContent(node)) continue;
    }
    // Anything else counts as content, so an empty `{#if}` does too.
    return true;
  }
  return false;
}

function hasSvgTitle(fragment: AST.Fragment | null | undefined): boolean {
  return (fragment?.nodes ?? []).some((node) => {
    // eslint-disable-next-line typescript/switch-exhaustiveness-check -- any other node may render a title
    switch (node.type) {
      case "RegularElement":
        return node.name === "title" && hasContent(node);
      case "Text":
      case "Comment":
      case "ExpressionTag":
      case "ConstTag":
      case "DeclarationTag":
      case "DebugTag":
      case "SnippetBlock":
        return false;
      case "IfBlock":
        return hasSvgTitle(node.consequent) || hasSvgTitle(node.alternate);
      case "EachBlock":
        return hasSvgTitle(node.body) || hasSvgTitle(node.fallback);
      case "AwaitBlock":
        return (
          hasSvgTitle(node.pending) ||
          hasSvgTitle(node.then) ||
          hasSvgTitle(node.catch)
        );
      case "KeyBlock":
      case "SvelteBoundary":
        return hasSvgTitle(node.fragment);
      default:
        return true;
    }
  });
}

function hasInputChild(label: Element): boolean {
  let found = false;
  const visit = (node: Node): void => {
    if (found) return;
    if (
      node.type === "SvelteElement" ||
      node.type === "SlotElement" ||
      node.type === "Component" ||
      node.type === "RenderTag" ||
      (node.type === "RegularElement" &&
        (labelable.includes(node.name) || node.name === "slot"))
    ) {
      found = true;
      return;
    }
    forEachChild(node, (child) => visit(child), markupVisitorKeys);
  };
  forEachChild(label, (child) => visit(child), markupVisitorKeys);
  return found;
}

function isParent(
  path: readonly AST.SvelteNode[],
  elements: string[],
): boolean {
  for (let i = path.length - 1; i >= 0; i--) {
    const parent = path[i];
    if (!parent) continue;
    // Unknown, so don't warn.
    if (parent.type === "SvelteElement") return true;
    if (parent.type === "RegularElement") return elements.includes(parent.name);
  }
  return false;
}

function validateAriaAttributeValue(
  attribute: AST.Attribute,
  name: string,
  schema: { readonly type: string; readonly values?: readonly string[] },
  raw: string | true | null,
  warn: Warn,
): void {
  if (raw === null) return;
  const value = raw === true ? "" : raw;
  switch (schema.type) {
    case "id":
    case "string":
      if (value === "") {
        warn(
          attribute,
          "a11y_incorrect_aria_attribute_type",
          a11y_incorrect_aria_attribute_type(name, "non-empty string"),
        );
      }
      break;
    case "number":
      if (value === "" || Number.isNaN(Number(value))) {
        warn(
          attribute,
          "a11y_incorrect_aria_attribute_type",
          a11y_incorrect_aria_attribute_type(name, "number"),
        );
      }
      break;
    case "boolean":
      if (value !== "true" && value !== "false") {
        warn(
          attribute,
          "a11y_incorrect_aria_attribute_type_boolean",
          a11y_incorrect_aria_attribute_type_boolean(name),
        );
      }
      break;
    case "idlist":
      if (value === "") {
        warn(
          attribute,
          "a11y_incorrect_aria_attribute_type_idlist",
          a11y_incorrect_aria_attribute_type_idlist(name),
        );
      }
      break;
    case "integer":
      if (value === "" || !Number.isInteger(Number(value))) {
        warn(
          attribute,
          "a11y_incorrect_aria_attribute_type_integer",
          a11y_incorrect_aria_attribute_type_integer(name),
        );
      }
      break;
    case "token": {
      const values = schema.values ?? [];
      if (!values.includes(value.toLowerCase())) {
        warn(
          attribute,
          "a11y_incorrect_aria_attribute_type_token",
          a11y_incorrect_aria_attribute_type_token(
            name,
            list(values.map((v) => `"${v}"`)),
          ),
        );
      }
      break;
    }
    case "tokenlist": {
      const values = schema.values ?? [];
      if (
        value
          .toLowerCase()
          .split(WHITESPACES)
          .some((token) => !values.includes(token))
      ) {
        warn(
          attribute,
          "a11y_incorrect_aria_attribute_type_tokenlist",
          a11y_incorrect_aria_attribute_type_tokenlist(
            name,
            list(values.map((v) => `"${v}"`)),
          ),
        );
      }
      break;
    }
    case "tristate":
      if (value !== "true" && value !== "false" && value !== "mixed") {
        warn(
          attribute,
          "a11y_incorrect_aria_attribute_type_tristate",
          a11y_incorrect_aria_attribute_type_tristate(name),
        );
      }
      break;
  }
}

function warnMissingAttribute(
  node: Element,
  attributes: string[],
  warn: Warn,
  name = node.name,
): void {
  const first = attributes[0] ?? "";
  const article =
    STARTS_WITH_VOWEL.test(first) || first === "href" ? "an" : "a";
  const sequence =
    attributes.length > 1
      ? `${attributes.slice(0, -1).join(", ")} or ${attributes.at(-1)}`
      : first;
  warn(
    node,
    "a11y_missing_attribute",
    a11y_missing_attribute(name, article, sequence),
  );
}
