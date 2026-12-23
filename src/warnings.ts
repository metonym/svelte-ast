// The warnings svelte's compiler gives besides the a11y ones, without
// svelte's compiler. svelte is MIT licensed.
import { a11yChecks } from "./a11y-checks";
import { componentWarnings } from "./component-warnings";
import { unusedSelectors } from "./css-unused";
import { jsWarnings } from "./js-warnings";
import { legacyModeWarning } from "./legacy-mode";
import { internalScopes, type ScopesInternal } from "./scope-warnings";
import { staticReader } from "./static-value";
import { templateWarnings } from "./template-warnings";
import type { AST } from "./types/svelte-ast";

/**
 * A warning svelte's compiler gives, with svelte's code, message
 * and position.
 */
export interface CompilerWarning {
  /** svelte's code, such as `"css_unused_selector"`. */
  code: string;
  /**
   * svelte's message: the reason, a line break, and the link to the
   * warning's docs.
   */
  message: string;
  start: number;
  end: number;
}

export interface CompilerWarningsOptions {
  /**
   * The component's source, as passed to {@link parse}. svelte reads it
   * to tell `<div/>` from `<div></div>`, which the AST doesn't.
   */
  source: string;
  /**
   * The component's file name, as svelte's `filename` option. It names
   * the self-import `svelte_self_deprecated` suggests: `Self` without one.
   */
  filename?: string;
  /**
   * Whether the component compiles as a custom element, as svelte's
   * `customElement` option. `<svelte:options customElement>` counts
   * without it, except for `options_missing_custom_element`.
   * Default `false`.
   */
  customElement?: boolean;
  /**
   * Whether the component compiles with svelte's `experimental.async`
   * option, which deprecates `{#await}`. Default `false`.
   */
  async?: boolean;
  /**
   * Whether the component compiles in runes mode, as {@link isRunesMode}
   * says. It decides how `<!-- svelte-ignore -->` reads its codes: in
   * runes mode only svelte 5's codes, separated by commas, count; in
   * legacy mode svelte 4's codes do too. Default `false`.
   */
  runes?: boolean;
  /**
   * Whether to give the `a11y_…` warnings too, as `svelte-ast/a11y`'s
   * {@link a11yWarnings} does, from the same walk of the markup: a caller
   * that wants both walks it once. Default `false`.
   */
  a11y?: boolean;
}

/**
 * The warnings svelte's compiler gives for a component besides the
 * `a11y_…` ones (see `svelte-ast/a11y`), with the same codes, messages and
 * positions, and none that a `<!-- svelte-ignore -->` comment silences.
 * `ast` must come from {@link parse} with `css` left on.
 *
 * The codes it gives: `action_deprecated`, `attribute_avoid_is`,
 * `attribute_global_event_reference`, `attribute_illegal_colon`,
 * `attribute_invalid_property_name`, `attribute_quoted`,
 * `await_block_deprecated`,
 * `bidirectional_control_characters`, `bind_invalid_each_rest`,
 * `block_empty`, `class_directive_deprecated`,
 * `component_name_lowercase`, `const_tag_deprecated`,
 * `css_unused_selector`, `custom_element_props_identifier`,
 * `debug_tag_deprecated`, `element_implicitly_closed`,
 * `element_invalid_self_closing_tag`, `event_directive_deprecated`,
 * `export_let_unused`, `legacy_code`, `legacy_component_creation`,
 * `legacy_mode_deprecated`, `let_directive_deprecated`,
 * `node_invalid_placement_ssr`, `non_reactive_update`,
 * `options_deprecated_accessors`, `options_deprecated_immutable`,
 * `options_missing_custom_element`, `perf_avoid_inline_class`,
 * `perf_avoid_nested_class`, `reactive_declaration_invalid_placement`,
 * `reactive_declaration_module_script_dependency`,
 * `script_context_deprecated`, `script_unknown_attribute`,
 * `slot_attribute_deprecated`, `slot_element_deprecated`,
 * `slots_deprecated`, `state_referenced_locally`,
 * `store_rune_conflict`, `svelte_component_deprecated`,
 * `svelte_element_invalid_this`, `svelte_fragment_deprecated`,
 * `svelte_self_deprecated` and `unknown_code`.
 *
 * With `a11y: true`, it gives the `a11y_…` ones too.
 *
 * `parse` records `element_implicitly_closed` and
 * `svelte_element_invalid_this` with the AST it returns, so a copy of
 * it gets neither.
 *
 * ```ts
 * import { isRunesMode, parse } from "svelte-ast";
 * import { compilerWarnings } from "svelte-ast/warnings";
 *
 * const warnings = compilerWarnings(parse(source), {
 *   source,
 *   runes: isRunesMode(source),
 * });
 * ```
 */
export function compilerWarnings(
  ast: AST.Root,
  options: CompilerWarningsOptions,
): CompilerWarning[] {
  const warnings: CompilerWarning[] = [];
  const runes = options.runes ?? false;
  let analysis: ScopesInternal | undefined;
  const scopes = () => (analysis ??= internalScopes(ast));
  const push = (
    node: { start: number; end: number },
    code: string,
    message: string,
  ) => {
    warnings.push({ code, message, start: node.start, end: node.end });
  };
  // The template checks, the CSS check's element lists and, if asked
  // for, the a11y checks share one walk, so the markup is walked once.
  const css = unusedSelectors(ast, runes, scopes);
  templateWarnings(
    ast,
    {
      runes,
      source: options.source,
      filename: options.filename,
      customElement:
        (options.customElement ?? false) ||
        ast.options?.customElement !== undefined,
      async: options.async ?? false,
      scopes,
    },
    push,
    {
      ...css?.hooks,
      ...(options.a11y === true && {
        element: a11yChecks(warnings, staticReader(ast, runes, scopes)),
      }),
    },
  );
  css?.finish(push);
  componentWarnings(ast, runes, options.customElement ?? false, push);
  jsWarnings(
    ast,
    options.source,
    {
      runes,
      customElement:
        (options.customElement ?? false) ||
        ast.options?.customElement !== undefined,
      scopes,
    },
    push,
  );
  if (!runes) legacyModeWarning(ast, options.source, scopes, push);
  return warnings;
}
