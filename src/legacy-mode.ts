// legacy_mode_deprecated: the first thing in a component that needs
// legacy mode, from svelte 5's phases/2-analyze/index.js. svelte is
// MIT licensed.
import type { Binding } from "./scope";
import {
  contains,
  mayHaveLegacyState,
  ScopeFacts,
  type ScopesInternal,
} from "./scope-warnings";
import { skipTypeWrappers } from "./skip-type-wrappers";
import { commentsBefore, ignoreCodes } from "./svelte-ignore";
import type { Identifier } from "./types/estree";
import type { AST } from "./types/svelte-ast";
import { valueVisitorKeys, walk } from "./walk";

type Node = AST.SvelteNode;
type Spanned = Exclude<Node, AST.Fragment>;
interface Span {
  start: number;
  end: number;
}
type Warn = (node: Span, code: string, message: string) => void;

const CODE = "legacy_mode_deprecated";

export function legacyModeWarning(
  ast: AST.Root,
  source: string,
  scopes: () => ScopesInternal,
  warn: Warn,
): void {
  const found = legacyNode(ast, source, scopes);
  if (found === null) return;
  const [node, suggestion] = found;
  if (source.includes("svelte-ignore") && ignoredAt(ast, node)) return;
  warn(
    node,
    CODE,
    `Legacy mode is deprecated. ${suggestion}\nhttps://svelte.dev/e/${CODE}`,
  );
}

function legacyNode(
  ast: AST.Root,
  source: string,
  scopes: () => ScopesInternal,
): [Spanned, string] | null {
  if (ast.options?.runes === false) {
    const option = ast.options.attributes.find(({ name }) => name === "runes");
    return option
      ? [option, "Remove `runes={false}` from `<svelte:options>`"]
      : null;
  }
  const statement = legacyStatement(ast);
  const props = legacyProps(ast, source, scopes);
  if (props !== null && props.start < (statement?.[0].start ?? Infinity)) {
    return [props, `Replace \`${props.name}\` with \`$props()\``];
  }
  if (statement !== null) return statement;
  let analyzed: ScopeFacts | undefined;
  const facts = () => (analyzed ??= new ScopeFacts(scopes()));
  const assignment = eachAssignment(ast, source, facts);
  if (assignment !== null) {
    return [
      assignment,
      "Assign or bind to the array by index (e.g. `items[i]`) instead of the each block argument",
    ];
  }
  const state = mayHaveLegacyState(ast, source)
    ? implicitState(ast, source, facts())
    : null;
  return state === null
    ? null
    : [
        state,
        `Declare \`${state.name}\` with \`$state(...)\` to make it reactive`,
      ];
}

function legacyStatement(ast: AST.Root): [Spanned, string] | null {
  const body = ast.instance?.content.body ?? [];
  const reassignable = new Set<string>();
  for (const node of body) {
    const declaration =
      node.type === "ExportNamedDeclaration" ? node.declaration : node;
    if (
      declaration?.type !== "VariableDeclaration" ||
      (declaration.kind !== "let" && declaration.kind !== "var")
    ) {
      continue;
    }
    for (const { id } of declaration.declarations) {
      walk(id, {
        enter(inner) {
          if (inner.type === "Identifier") reassignable.add(inner.name);
        },
      });
    }
  }
  for (const node of body) {
    if (node.type === "LabeledStatement" && node.label.name === "$") {
      return [
        node,
        "Replace `$:` statements with `$derived(...)` or `$effect(...)`",
      ];
    }
    if (node.type !== "ExportNamedDeclaration" || node.source) continue;
    const { declaration } = node;
    if (
      declaration
        ? declaration.type === "VariableDeclaration" &&
          (declaration.kind === "let" || declaration.kind === "var")
        : node.specifiers.some(
            ({ local, exported }) =>
              local.type === "Identifier" &&
              exported.type === "Identifier" &&
              reassignable.has(local.name),
          )
    ) {
      return [
        node,
        "Declare props with `$props()` instead of exporting variables",
      ];
    }
  }
  return null;
}

function legacyProps(
  ast: AST.Root,
  source: string,
  scopes: () => ScopesInternal,
) {
  if (!source.includes("$$props") && !source.includes("$$restProps")) {
    return null;
  }
  const first = new Map<string, { node: Identifier; markup: boolean }>();
  const { module, instance } = ast;
  for (const { node, type } of scopes().allReferences()) {
    if (type || (node.name !== "$$props" && node.name !== "$$restProps")) {
      continue;
    }
    const markup = !(
      (module && contains(module, node)) ||
      (instance && contains(instance, node))
    );
    const other = first.get(node.name);
    if (
      other === undefined ||
      (other.markup === markup ? node.start < other.node.start : other.markup)
    ) {
      first.set(node.name, { node, markup });
    }
  }
  let earliest: Identifier | null = null;
  for (const { node } of first.values()) {
    if (earliest === null || node.start < earliest.start) earliest = node;
  }
  return earliest;
}

function eachAssignment(
  ast: AST.Root,
  source: string,
  facts: () => ScopeFacts,
): Spanned | null {
  if (!source.includes("{#each")) return null;
  let found: Spanned | null = null;
  walk(
    ast.fragment,
    {
      enter: (node) => {
        let target: Node;
        if (node.type === "AssignmentExpression") target = node.left;
        else if (node.type === "UpdateExpression") target = node.argument;
        else if (node.type === "BindDirective") target = node.expression;
        else return;
        const id = skipTypeWrappers(target);
        if (
          id.type === "Identifier" &&
          (found === null || node.start < found.start) &&
          facts().referenced(id)?.kind === "each"
        ) {
          found = node;
        }
      },
    },
    valueVisitorKeys,
  );
  return found;
}

// The first script variable something reassigns and the markup reads
// where it would update.
function implicitState(ast: AST.Root, source: string, facts: ScopeFacts) {
  const { module, instance } = facts.scopes;
  const inert = inertSpans(ast);
  const scripts = [ast.module, ast.instance].filter((script) => script != null);
  const inMarkup = (node: Span) =>
    !scripts.some((script) => contains(script, node));
  const reads = (binding: Binding, store: boolean) =>
    binding.references.some(
      ({ node, store: subscribes }) =>
        subscribes === store &&
        inMarkup(node) &&
        !inert.some((span) => contains(span, node)),
    );
  const labels = (ast.instance?.content.body ?? []).filter(
    (node) => node.type === "LabeledStatement" && node.label.name === "$",
  );
  const eachState = eachSources(source, facts);
  for (const scope of [instance, module]) {
    for (const binding of scope.declarations.values()) {
      if (
        binding.node === null ||
        binding.kind === "import" ||
        binding.kind === "reactive" ||
        !facts.reassigned(binding)
      ) {
        continue;
      }
      // The markup, a `$:` or a `$name` that reads it makes it state;
      // a module script's binding needs an `{#each}` that updates its items.
      const isState =
        eachState.has(binding) ||
        binding.references.some(({ node, store }) =>
          store
            ? binding.kind === "let"
            : scope === instance &&
              (inMarkup(node) || labels.some((label) => contains(label, node))),
        );
      if (isState && (reads(binding, false) || reads(binding, true))) {
        return facts.nodeOf(binding, binding.node);
      }
    }
  }
  return null;
}

function eachSources(source: string, facts: ScopeFacts): Set<Binding> {
  const sources = new Set<Binding>();
  if (!source.includes("{#each")) return sources;
  const blocks = new Set<Node>();
  for (const { binding, writes, mutates } of facts.scopes.allReferences()) {
    if (
      (writes || mutates) &&
      (binding?.kind === "each" || binding?.kind === "each-index")
    ) {
      blocks.add(binding.declaration);
    }
  }
  if (blocks.size === 0) return sources;
  for (const { node, binding, store } of facts.scopes.allReferences()) {
    if (binding === null || store) continue;
    for (const block of blocks) {
      if (block.type === "EachBlock" && contains(block.expression, node)) {
        sources.add(binding);
      }
    }
  }
  return sources;
}

// svelte skips these since they read a value once, later or not at all.
function inertSpans(ast: AST.Root): Span[] {
  const spans: Span[] = [];
  walk(
    ast.fragment,
    {
      enter(node, parent) {
        if (
          node.type === "FunctionDeclaration" ||
          node.type === "FunctionExpression" ||
          node.type === "ArrowFunctionExpression" ||
          node.type === "DeclarationTag" ||
          node.type === "OnDirective" ||
          (node.type === "BindDirective" && node.name === "this")
        ) {
          spans.push(node);
        } else if (node.type === "AssignmentExpression") {
          const left = skipTypeWrappers(node.left);
          if (node.operator === "=" && left.type === "Identifier") {
            spans.push(left);
          }
        } else if (
          node.type === "Attribute" &&
          node.name.startsWith("on") &&
          parent?.type !== "Component" &&
          parent?.type !== "SvelteComponent" &&
          parent?.type !== "SvelteSelf" &&
          isExpression(node.value)
        ) {
          spans.push(node);
        }
      },
    },
    valueVisitorKeys,
  );
  return spans;
}

function isExpression(value: AST.Attribute["value"]): boolean {
  if (value === true) return false;
  return (
    !Array.isArray(value) ||
    (value.length === 1 && value[0]?.type === "ExpressionTag")
  );
}

function ignoredAt(ast: AST.Root, target: Span): boolean {
  const ignores = (text: string) => ignoreCodes(text, false).includes(CODE);
  if (ast.options && contains(ast.options, target)) {
    const { nodes } = ast.fragment;
    const { start } = ast.options;
    const index = nodes.findLastIndex((node) => node.end === start);
    return commentsBefore(nodes, index, start, true).some(({ data }) =>
      ignores(data),
    );
  }
  let ignored = false;
  const script = [ast.module, ast.instance].find(
    (at) => at && contains(at, target),
  );
  walk(script ? script.content : ast.fragment, {
    enter(node) {
      if (node.type === "Fragment") {
        const { nodes } = node;
        const index = nodes.findIndex((child) => contains(child, target));
        const child = nodes[index];
        if (child && child.type !== "Text") {
          const start = node === ast.fragment ? child.start : undefined;
          ignored ||= commentsBefore(nodes, index - 1, start).some(({ data }) =>
            ignores(data),
          );
        }
      } else if (contains(node, target) && "leadingComments" in node) {
        ignored ||= (node.leadingComments ?? []).some(({ value }) =>
          ignores(value),
        );
      }
    },
  });
  return ignored;
}
