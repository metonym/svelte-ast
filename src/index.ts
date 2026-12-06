export type { ParseErrorCode } from "./errors";
export type {
  AmbiguousExport,
  FollowedExport,
  FollowExportsResult,
  MissingExportSource,
} from "./follow-exports";
export { followExports } from "./follow-exports";
export { isValidType } from "./is-valid-type";
export type {
  LexedAttribute,
  LexedComponent,
  LexedContent,
  LexedDynamicImport,
  LexedExport,
  LexedExportSpecifier,
  LexedImport,
  LexedImportSpecifier,
  LexedOptions,
  LexedScript,
  LexedSource,
  LexedStatement,
  LexedString,
  LexedStyle,
  LexImportsExportsOptions,
} from "./lexer";
export {
  lexComponent,
  lexDynamicImports,
  lexImportsExports,
  lexStrings,
} from "./lexer";
export type {
  ExportKind,
  LocalExport,
  ModuleExports,
  ReExport,
  StarExport,
} from "./module-exports";
export { SvelteAstError, type SvelteAstErrorCode } from "./nodes";
export type {
  FollowExportsOptions,
  ParseExportsOptions,
  ParseImportsExportsOptions,
  ParseModuleOptions,
  ParseOptions,
} from "./options";
export { parse } from "./parse";
export { parseExports } from "./parse-exports";
export { parseImportsExports } from "./parse-imports-exports";
export { ParseError, parseModule } from "./parse-module";
export { parseSections } from "./parse-sections";
export { isRunesMode } from "./runes";
export type {
  AnalyzeScopesOptions,
  Binding,
  BindingKind,
  Reference,
  Scope,
  Scopes,
} from "./scope";
export { analyzeScopes } from "./scope";
export type * from "./types/estree";
export type { AST } from "./types/svelte-ast";
export type * from "./types/typescript";
export type { Visitor, VisitorKeys } from "./walk";
export {
  children,
  createLocator,
  extractIdentifiers,
  forEachChild,
  isReference,
  locate,
  markupVisitorKeys,
  SKIP,
  STOP,
  skipTypeWrappers,
  valueVisitorKeys,
  visitorKeys,
  walk,
} from "./walk";
