// A port of svelte's a11y checks (src/compiler/phases/2-analyze/visitors/
// shared/a11y/index.js), which svelte runs on every element as it
// analyzes a component, with its `svelte-ignore` handling from
// phases/2-analyze/index.js and utils/extract_svelte_ignore.js. The tables
// in `a11y-data.ts` and the messages in `a11y-messages.ts` are generated
// from svelte's sources. svelte is MIT licensed.
import {
  a11yDistractingElements,
  a11yImplicitSemantics,
  a11yInteractiveHandlers,
  a11yLabelable,
  a11yNestedImplicitSemantics,
  a11yNonInteractiveElementToInteractiveRoleExceptions,
  a11yRecommendedInteractiveHandlers,
  a11yRequiredAttributes,
  a11yRequiredContent,
  abstractRoles as abstractRolesData,
  addressTypeTokens as addressTypeTokensData,
  ariaAttributes as ariaAttributesData,
  ariaProperties as ariaPropertiesData,
  ariaRoles as ariaRolesData,
  autofillContactFieldNameTokens as autofillContactFieldNameTokensData,
  autofillFieldNameTokens as autofillFieldNameTokensData,
  comboboxIfList as comboboxIfListData,
  contactTypeTokens as contactTypeTokensData,
  ElementInteractivity,
  inputTypeToImplicitRole as inputTypeToImplicitRoleData,
  interactiveElementAxObjectSchemas as interactiveElementAxObjectSchemasData,
  interactiveElementRoleSchemas as interactiveElementRoleSchemasData,
  interactiveRoles as interactiveRolesData,
  invisibleElements as invisibleElementsData,
  menuitemTypeToImplicitRole as menuitemTypeToImplicitRoleData,
  nonInteractiveElementAxObjectSchemas as nonInteractiveElementAxObjectSchemasData,
  nonInteractiveElementRoleSchemas as nonInteractiveElementRoleSchemasData,
  nonInteractiveRoles as nonInteractiveRolesData,
  presentationRoles as presentationRolesData,
  roleProps as rolePropsData,
  semanticRoleElements as semanticRoleElementsData,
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
  a11y_unknown_aria_attribute,
  a11y_unknown_role,
} from "./a11y-messages";
import type { ElementVisitor } from "./markup-walk";
import type { ReadStatic } from "./static-value";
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
type Interactivity =
  (typeof ElementInteractivity)[keyof typeof ElementInteractivity];
interface Schema {
  readonly name: string;
  readonly attributes?: readonly {
    readonly name: string;
    readonly value?: string;
  }[];
}

// The tables keyed by names from the markup are Maps, so a name such as
// `constructor` finds nothing rather than what Object.prototype holds.
const toMap = <T>(
  record: Readonly<Record<string, T>>,
): ReadonlyMap<string, T> => new Map(Object.entries(record));

// Each element's schemas, in their table's order, so a lookup tests only
// the schemas for its tag name.
const byName = <T extends Schema>(
  schemas: readonly T[],
): ReadonlyMap<string, readonly T[]> => {
  const map = new Map<string, T[]>();
  for (const schema of schemas) {
    const named = map.get(schema.name);
    if (named === undefined) map.set(schema.name, [schema]);
    else named.push(schema);
  }
  return map;
};
const NO_SCHEMAS: readonly never[] = [];

const distractingElements: ReadonlySet<string> = new Set(
  a11yDistractingElements,
);
const implicitSemantics: ReadonlyMap<string, string> = toMap(
  a11yImplicitSemantics,
);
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
const requiredContent: ReadonlySet<string> = new Set(a11yRequiredContent);
const abstractRoles: ReadonlySet<string> = new Set(abstractRolesData);
const addressTypeTokens: readonly string[] = addressTypeTokensData;
// The aria lists stay arrays for `fuzzymatch`, which keeps their order.
const ariaAttributes: readonly string[] = ariaAttributesData;
const ariaAttributeSet: ReadonlySet<string> = new Set(ariaAttributesData);
const ariaProperties: ReadonlyMap<
  string,
  { readonly type: string; readonly values?: readonly string[] }
> = toMap(ariaPropertiesData);
const ariaRoles: readonly string[] = ariaRolesData;
const ariaRoleSet: ReadonlySet<string> = new Set(ariaRolesData);
const autofillContactFieldNameTokens: readonly string[] =
  autofillContactFieldNameTokensData;
const autofillFieldNameTokens: readonly string[] = autofillFieldNameTokensData;
const comboboxIfList: readonly string[] = comboboxIfListData;
const contactTypeTokens: readonly string[] = contactTypeTokensData;
const inputTypeToImplicitRole: ReadonlyMap<string, string> = toMap(
  inputTypeToImplicitRoleData,
);
const interactiveElementAxObjectSchemas = byName<Schema>(
  interactiveElementAxObjectSchemasData,
);
const interactiveElementRoleSchemas = byName<Schema>(
  interactiveElementRoleSchemasData,
);
const interactiveRoles: ReadonlySet<string> = new Set(interactiveRolesData);
const invisibleElements: ReadonlySet<string> = new Set(invisibleElementsData);
const menuitemTypeToImplicitRole: ReadonlyMap<string, string> = toMap(
  menuitemTypeToImplicitRoleData,
);
const nonInteractiveElementAxObjectSchemas = byName<Schema>(
  nonInteractiveElementAxObjectSchemasData,
);
const nonInteractiveElementRoleSchemas = byName<Schema>(
  nonInteractiveElementRoleSchemasData,
);
const nonInteractiveRoles: ReadonlySet<string> = new Set(
  nonInteractiveRolesData,
);
const presentationRoles: ReadonlySet<string> = new Set(presentationRolesData);
const roleProps: ReadonlyMap<
  string,
  { readonly props: readonly string[]; readonly required: readonly string[] }
> = toMap(rolePropsData);
const semanticRoleElements = byName<
  Schema & { readonly roles: readonly string[] }
>(semanticRoleElementsData);
const { Interactive, NonInteractive, Static } = ElementInteractivity;

const HEADING_TAGS = /^h[1-6]$/;
const JS_PREFIX = /^\W*javascript:/i;
const NOT_WHITESPACE = /[^ \t\r\n]/;
const REDUNDANT_IMG_ALT = /\b(image|picture|photo)\b/i;
const STARTS_WITH_VOWEL = /^[aeiou]/;
const WHITESPACES = /\s+/;
const WHITESPACES_STRICT = /[ \t\n\r\f]+/g;
const UPPERCASE = /[A-Z]/g;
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
    const { value } = attribute;
    const tag = Array.isArray(value)
      ? value.length === 1
        ? value[0]
        : undefined
      : value;
    if (tag !== true && tag?.type === "ExpressionTag") {
      const known = readStatic(tag.expression);
      return known === null || Boolean(known.value);
    }
    // svelte sets `muted` as a property, so `muted=""` is off.
    return attribute.name !== "muted" || staticValue(attribute) !== "";
  });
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
  const attributes: AST.Attribute[] = [];
  const isDynamicElement = node.type === "SvelteElement";
  let hasSpread = false;
  let hasContenteditableAttr = false;
  let hasContenteditableBinding = false;

  for (const attribute of node.attributes) {
    switch (attribute.type) {
      case "Attribute":
        if (isEventAttribute(attribute)) {
          handlers.add(attribute.name.slice(2));
        } else {
          attributes.push(attribute);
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

  const interactivity = elementInteractivity(node.name, attributeMap);
  const isInteractive = interactivity === Interactive;
  const isNonInteractive = interactivity === NonInteractive;
  const isStatic = interactivity === Static;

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
      const type = name.slice(5);
      if (!ariaAttributeSet.has(type)) {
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
      const value = staticValue(attribute);
      const schema = ariaProperties.get(name);
      if (schema !== undefined)
        validateAriaAttributeValue(attribute, name, schema, value, warn);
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
        if (invisibleElements.has(node.name)) {
          warn(
            attribute,
            "a11y_misplaced_role",
            a11y_misplaced_role(node.name),
          );
        }
        const value = staticValue(attribute);
        if (typeof value !== "string") break;
        for (const currentRole of roleTokens(value)) {
          if (currentRole && isAbstractRole(currentRole)) {
            warn(
              attribute,
              "a11y_no_abstract_role",
              a11y_no_abstract_role(currentRole),
            );
          } else if (currentRole && !ariaRoleSet.has(currentRole)) {
            const match = fuzzymatch(currentRole, ariaRoles);
            warn(
              attribute,
              "a11y_unknown_role",
              a11y_unknown_role(currentRole, match ?? undefined),
            );
          }
          if (
            currentRole === implicitRole(node.name, attributeMap) &&
            // `<ul role="list">` brings back the semantics `list-style: none` removes.
            !["ul", "ol", "li", "menu"].includes(node.name) &&
            // `<a>` and `<area>` without `href` have no role of link.
            !(
              (node.name === "a" || node.name === "area") &&
              !attributeMap.has("href")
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
          if (
            !isDynamicElement &&
            !isSemanticRoleElement(currentRole, node.name, attributeMap)
          ) {
            const role = roleProps.get(currentRole);
            if (role) {
              const missing =
                !hasSpread &&
                role.required.some(
                  (prop) => !attributes.find((a) => a.name === prop),
                );
              if (missing) {
                warn(
                  attribute,
                  "a11y_role_has_required_aria_props",
                  a11y_role_has_required_aria_props(
                    currentRole,
                    list(
                      role.required.map((v) => `"${v}"`),
                      "and",
                    ),
                  ),
                );
              }
            }
          }
          if (
            !hasSpread &&
            !hasDisabledAttribute(attributeMap) &&
            !isHiddenFromScreenReader(node.name, attributeMap) &&
            !isPresentationRole(currentRole) &&
            isInteractiveRole(currentRole) &&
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
            (isNonInteractiveRole(currentRole) ||
              isPresentationRole(currentRole))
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
            isInteractiveRole(currentRole) &&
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

  const role = attributeMap.get("role");
  const roleStaticValue = effectiveRole(staticTextValue(role));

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

  const roleValue = role
    ? roleStaticValue
    : implicitRole(node.name, attributeMap);

  if (
    !isDynamicElement &&
    !isInteractive &&
    !isInteractiveRole(roleStaticValue)
  ) {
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

  const props = roleValue ? roleProps.get(roleValue)?.props : undefined;
  if (roleValue && props) {
    const isImplicit = role === undefined;
    for (const attr of attributes) {
      // An aria-* attribute the role doesn't support.
      if (!ariaProperties.has(attr.name) || props.includes(attr.name)) continue;
      if (isImplicit) {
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
    ((!isInteractive && isNonInteractiveRole(roleStaticValue)) ||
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
    !isPresentationRole(roleStaticValue) &&
    !isInteractive &&
    !isInteractiveRole(roleStaticValue) &&
    !isNonInteractive &&
    !isNonInteractiveRole(roleStaticValue) &&
    !isAbstractRole(roleStaticValue)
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

  const isLabelled =
    attributeMap.has("aria-label") ||
    attributeMap.has("aria-labelledby") ||
    attributeMap.has("title");

  switch (node.name) {
    case "a":
    case "button": {
      const isHidden =
        staticValue(attributeMap.get("aria-hidden")) === "true" ||
        staticValue(attributeMap.get("inert")) !== null;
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
        const id = staticValue(attributeMap.get("id"));
        const name = staticValue(attributeMap.get("name"));
        const ariaDisabled = staticValue(attributeMap.get("aria-disabled"));
        if (!id && !name && ariaDisabled !== "true")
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
    requiredContent.has(node.name) &&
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
const isNonInteractiveRole = (role: string | null | undefined) =>
  role != null && nonInteractiveRoles.has(role);
const isInteractiveRole = (role: string | null | undefined) =>
  role != null && interactiveRoles.has(role);
const isAbstractRole = (role: string | null | undefined) =>
  role != null && abstractRoles.has(role);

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

function elementInteractivity(
  tagName: string,
  attributeMap: Map<string, AST.Attribute>,
): Interactivity {
  if (
    (interactiveElementRoleSchemas.get(tagName) ?? NO_SCHEMAS).some((schema) =>
      matchSchema(schema, tagName, attributeMap),
    )
  )
    return Interactive;
  if (
    tagName !== "header" &&
    (nonInteractiveElementRoleSchemas.get(tagName) ?? NO_SCHEMAS).some(
      (schema) => matchSchema(schema, tagName, attributeMap),
    )
  ) {
    return NonInteractive;
  }
  if (
    (interactiveElementAxObjectSchemas.get(tagName) ?? NO_SCHEMAS).some(
      (schema) => matchSchema(schema, tagName, attributeMap),
    )
  ) {
    return Interactive;
  }
  if (
    (nonInteractiveElementAxObjectSchemas.get(tagName) ?? NO_SCHEMAS).some(
      (schema) => matchSchema(schema, tagName, attributeMap),
    )
  ) {
    return NonInteractive;
  }
  return Static;
}

function isSemanticRoleElement(
  role: string,
  tagName: string,
  attributeMap: Map<string, AST.Attribute>,
): boolean {
  return (semanticRoleElements.get(tagName) ?? NO_SCHEMAS).some(
    (schema) =>
      schema.name === tagName &&
      (!schema.attributes ||
        schema.attributes.every(
          (attr) =>
            attributeMap.has(attr.name) &&
            staticValue(attributeMap.get(attr.name)) === attr.value,
        )) &&
      schema.roles.includes(role),
  );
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
    if (attributeMap.has("list") && comboboxIfList.includes(type))
      return "combobox";
    return inputTypeToImplicitRole.get(type);
  }
  return implicitSemantics.get(name);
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
      (role) => ariaRoleSet.has(role) && !isAbstractRole(role),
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

function matchSchema(
  schema: Schema,
  tagName: string,
  attributeMap: Map<string, AST.Attribute>,
): boolean {
  if (schema.name !== tagName) return false;
  if (!schema.attributes) return true;
  return schema.attributes.every((schemaAttribute) => {
    const attribute = attributeMap.get(schemaAttribute.name);
    if (!attribute) return false;
    return !(
      schemaAttribute.value &&
      schemaAttribute.value !== staticTextValue(attribute)
    );
  });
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
