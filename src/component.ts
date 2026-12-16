import { readElement } from "./elements";
import {
  block_unclosed,
  element_unclosed,
  svelte_meta_invalid_content,
} from "./errors";
import { setSource } from "./locator";
import { withoutByteOrderMark } from "./markup";
import type { ParseOptions } from "./options";
import { readOptions } from "./read-options";
import { TemplateParserState } from "./state";
import type { Support } from "./support";
import { readTag } from "./tag";
import { readText } from "./text";
import type { AST } from "./types/svelte-ast";
import { hintTypeScript } from "./typescript-hint";

export function parseComponent(
  source: string,
  options: ParseOptions | undefined,
  support: Support,
): AST.Root {
  return readComponent(source, options, support, readNodes);
}

function readNodes(state: TemplateParserState): void {
  while (state.index < state.source.length) readNode(state);
}

// Parses a component with `read`, then checks what's left open. A syntax
// error in `read` gets svelte's hint when the component is TypeScript
// without `lang="ts"`.
export function readComponent(
  source: string,
  options: ParseOptions | undefined,
  support: Support,
  read: (state: TemplateParserState) => void,
): AST.Root {
  const state = componentState(source, options, support);
  try {
    read(state);
  } catch (error) {
    hintTypeScript(error, state, () => {
      const retry = componentState(
        source,
        { ...options, loc: false },
        support,
        true,
      );
      read(retry);
      return finishComponent(retry);
    });
    throw error;
  }
  return finishComponent(state);
}

function componentState(
  source: string,
  options: ParseOptions | undefined,
  support: Support,
  typescript = false,
): TemplateParserState {
  const template = withoutByteOrderMark(source);
  setSource(template);
  return new TemplateParserState(
    template.trimEnd(),
    template.length,
    support,
    options,
    typescript,
  );
}

function finishComponent(state: TemplateParserState): AST.Root {
  if (state.stack.length > 1) {
    const current = state.current();
    current.end = current.start + 1;
    if (current.type === "RegularElement") {
      element_unclosed(current, current.name);
    }
    block_unclosed(current);
  }

  const { nodes: rootNodes } = state.root.fragment;
  const optionsIndex = rootNodes.findIndex(
    (node) => node.type === "SvelteOptions",
  );
  const raw = rootNodes[optionsIndex];
  if (raw?.type === "SvelteOptions") {
    rootNodes.splice(optionsIndex, 1);
    state.root.options = readOptions(raw);
    const { nodes } = raw.fragment;
    const first = nodes[0];
    const last = nodes.at(-1);
    if (first && last) {
      svelte_meta_invalid_content(
        { start: first.start, end: last.end },
        raw.name,
      );
    }
  }

  return state.root;
}

export function readNode(state: TemplateParserState): void {
  if (state.match("<")) {
    readElement(state);
  } else if (state.match("{")) {
    readTag(state);
  } else {
    readText(state);
  }
}
