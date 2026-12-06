import type { ParserConstructor } from "./acorn-internals";
import type { EntityNames } from "./html-entities";
import { SvelteAstError } from "./nodes";
import type { EntitySupport, TypeScriptSupport } from "./options";

interface TypeScriptInternals extends TypeScriptSupport {
  readonly parser: ParserConstructor;
}

interface EntityInternals extends EntitySupport {
  readonly names: () => EntityNames;
}

export interface Support {
  typescript: ParserConstructor | undefined;
  entityNames: () => EntityNames;
}

export function typeScriptSupport(
  parser: ParserConstructor,
): TypeScriptSupport {
  const internals: TypeScriptInternals = { support: "typescript", parser };
  return internals;
}

export function entitySupport(names: () => EntityNames): EntitySupport {
  const internals: EntityInternals = { support: "entities", names };
  return internals;
}

const isTypeScriptInternals = (
  support: TypeScriptSupport,
): support is TypeScriptInternals => "parser" in support;

const isEntityInternals = (
  support: EntitySupport,
): support is EntityInternals => "names" in support;

export function typeScriptParser(
  support: TypeScriptSupport | undefined,
): ParserConstructor | undefined {
  return support && isTypeScriptInternals(support) ? support.parser : undefined;
}

export function entityNamesOf(
  support: EntitySupport | undefined,
): (() => EntityNames) | undefined {
  return support && isEntityInternals(support) ? support.names : undefined;
}

export function missingTypeScript(): never {
  throw new SvelteAstError(
    "SA_TYPESCRIPT_MISSING",
    'svelte-ast: parsing TypeScript needs `typescript` from "svelte-ast/typescript": createParser({ typescript }) or createModuleParser({ typescript })',
  );
}
