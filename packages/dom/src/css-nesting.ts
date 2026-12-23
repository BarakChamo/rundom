// Extends the pinned CSS parser's style-block dispatch while retaining its tokenizer and recovery.
import { createRequire } from "node:module";
import type { Block, CssLocation, CssNode, List, ParseOptions } from "css-tree";
import { scanFlatStyleSheet, UnreadDeclarationBlock } from "./css-flat-sheet.js";
const require = createRequire(import.meta.url);
type Parse = typeof import("css-tree").parse;
type Tokens = {
  BadString: number;
  Delim: number;
  Comma: number;
  Colon: number;
  Ident: number;
  WhiteSpace: number;
  Comment: number;
  Semicolon: number;
  AtKeyword: number;
  LeftCurlyBracket: number;
  RightCurlyBracket: number;
  Function: number;
  LeftParenthesis: number;
  RightParenthesis: number;
  LeftSquareBracket: number;
  RightSquareBracket: number;
};
type Consumer = (this: BlockParser) => CssNode;
type BlockParser = {
  tokenType: number;
  tokenStart: number;
  tokenEnd: number;
  tokenIndex: number;
  tokenCount: number;
  parseValue: boolean;
  parseCustomProperty: boolean;
  source: string;
  eof: boolean;
  createList: () => List<CssNode>;
  getLocation: (start: number, end: number) => CssLocation | null;
  eat: (type: number) => void;
  next: () => void;
  lookupType: (offset: number) => number;
  getTokenType: (index: number) => number;
  getTokenStart: (index: number) => number;
  getTokenEnd: (index: number) => number;
  getBlockTokenPairIndex: (index: number) => number;
  skip: (count: number) => void;
  isDelim: (character: number) => boolean;
  parseWithFallback: (consume: Consumer, fallback: Consumer) => CssNode;
  Rule: Consumer;
  Declaration: Consumer;
  Atrule: (nested: boolean) => CssNode;
  Block: (nested: boolean) => Block;
  Raw: (stop: ((type: number) => number) | null, trim: boolean) => CssNode;
  consumeUntilSemicolonIncluded: (type: number) => number;
};
type ParserConfiguration = {
  node: {
    StyleSheet: { parse: Consumer };
    Block: { parse: BlockParser["Block"] };
  };
  atrule: Record<
    "scope" | "layer",
    { parse: { block: (this: BlockParser, nested?: boolean) => Block } }
  >;
};
type Syntax = {
  List: new <T>() => List<T>;
  parse: Parse;
  tokenTypes: Tokens;
  tokenize: (source: string, visit: (type: number, start: number, end: number) => void) => void;
  ident: { decode: (value: string) => string };
  fork: (extend: (configuration: ParserConfiguration) => ParserConfiguration) => { parse: Parse };
};
let syntax: Syntax | undefined;
let extendedParse: Parse | undefined;
function css(): Syntax {
  return (syntax ??= require("./css-runtime.cjs").cssTree);
}

function raw(this: BlockParser): CssNode {
  return this.Raw(null, true);
}
function rawDeclaration(this: BlockParser): CssNode {
  return this.Raw(this.consumeUntilSemicolonIncluded, true);
}
function rule(this: BlockParser): CssNode {
  return this.parseWithFallback(this.Rule, raw);
}
function declaration(this: BlockParser): CssNode {
  const node = this.parseWithFallback(this.Declaration, rawDeclaration);
  if (this.tokenType === css().tokenTypes.Semicolon) this.next();
  return node;
}
/** The token closing the braces of `name:{…}`, except of a custom property, which may hold more. */
function declarationBlockEnd(parser: BlockParser): number | undefined {
  const tokens = css().tokenTypes;
  if (parser.tokenType !== tokens.Ident) return;
  let offset = 1;
  const skipTrivia = () => {
    while (
      parser.tokenIndex + offset < parser.tokenCount &&
      (parser.lookupType(offset) === tokens.WhiteSpace ||
        parser.lookupType(offset) === tokens.Comment)
    )
      offset++;
  };
  skipTrivia();
  if (parser.lookupType(offset) !== tokens.Colon) return;
  offset++;
  skipTrivia();
  if (parser.lookupType(offset) !== tokens.LeftCurlyBracket) return;
  const name = parser.source.slice(parser.tokenStart, parser.tokenEnd);
  if (css().ident.decode(name).startsWith("--")) return;
  const closing = parser.getBlockTokenPairIndex(parser.tokenIndex + offset);
  return closing < 0 ? parser.tokenCount : closing;
}
/** Whether nothing but `!important` follows a declaration's braces, so they can be its whole value. */
function endsDeclaration(parser: BlockParser, closing: number): boolean {
  const tokens = css().tokenTypes;
  let index = closing + 1;
  while (
    index < parser.tokenCount &&
    (parser.getTokenType(index) === tokens.WhiteSpace ||
      parser.getTokenType(index) === tokens.Comment)
  )
    index++;
  if (index >= parser.tokenCount) return true;
  const type = parser.getTokenType(index);
  return (
    type === tokens.Semicolon ||
    type === tokens.RightCurlyBracket ||
    parser.source[parser.getTokenStart(index)] === "!"
  );
}
function startsRule(parser: BlockParser, nested: boolean): boolean {
  if (parser.isDelim(38)) return true;
  const tokens = css().tokenTypes;
  if (
    nested &&
    parser.tokenType === tokens.Ident &&
    css().ident.decode(parser.source.slice(parser.tokenStart, parser.tokenEnd)).startsWith("--")
  )
    return false;
  let depth = 0;
  // Lookahead cannot exceed the finite native token stream; strings and comments are atomic tokens.
  for (let offset = 0; parser.tokenIndex + offset < parser.tokenCount; offset++) {
    const type = parser.lookupType(offset);
    if (
      type === tokens.Function ||
      type === tokens.LeftParenthesis ||
      type === tokens.LeftSquareBracket
    )
      depth++;
    else if (type === tokens.RightParenthesis || type === tokens.RightSquareBracket) depth--;
    else if (depth === 0) {
      if (type === tokens.LeftCurlyBracket) return true;
      if (type === tokens.Semicolon || type === tokens.RightCurlyBracket) return false;
    }
  }
  return false;
}
function block(this: BlockParser, nested = false): Block {
  const tokens = css().tokenTypes,
    start = this.tokenStart,
    children = this.createList();
  this.eat(tokens.LeftCurlyBracket);
  // Every iteration advances through native parsing or consumes one token; EOF bounds recovery.
  while (!this.eof && this.tokenType !== tokens.RightCurlyBracket) {
    if (
      this.tokenType === tokens.WhiteSpace ||
      this.tokenType === tokens.Comment ||
      this.tokenType === tokens.Semicolon
    ) {
      this.next();
      continue;
    }
    if (this.tokenType === tokens.AtKeyword) {
      children.push(
        this.parseWithFallback(function () {
          return this.Atrule(nested);
        }, raw),
      );
      continue;
    }
    // Outside a style rule nothing is a declaration, so recovery consumes the block as a rule's.
    const closing = nested ? declarationBlockEnd(this) : undefined;
    // Text after the braces makes the declaration invalid; it ends there, sparing what follows.
    if (closing !== undefined && !endsDeclaration(this, closing)) {
      this.skip(closing - this.tokenIndex + 1);
      continue;
    }
    // A stray declaration in a rule-only block ends at its semicolon, sparing the rule after it.
    const isRule = closing === undefined && startsRule(this, nested);
    children.push((isRule ? rule : declaration).call(this));
  }
  if (!this.eof) this.eat(tokens.RightCurlyBracket);
  const loc = this.getLocation(start, this.tokenStart);
  return { type: "Block", ...(loc ? { loc } : {}), children };
}

function hasNesting(parser: BlockParser): boolean {
  const { tokenTypes, ident } = css();
  let depth = 0;
  // The native tokenizer has already separated strings, URLs, escapes and comments.
  for (let i = 0; i < parser.tokenCount; i++) {
    const type = parser.getTokenType(i);
    if (type === tokenTypes.LeftCurlyBracket) {
      if (++depth > 1) return true;
    } else if (type === tokenTypes.RightCurlyBracket) depth--;
    else if (type === tokenTypes.AtKeyword) {
      const name = parser.source.slice(parser.getTokenStart(i) + 1, parser.getTokenEnd(i));
      if (ident.decode(name).toLowerCase() === "scope") return true;
    }
  }
  return false;
}

// These compact declarations have one explicit property, a raw value and a
// terminating semicolon. More involved syntax stays with native recovery.
const compactDeclarations =
  /^(?:(?:--|-?)[a-zA-Z_][\w-]*:(?:[a-zA-Z_0-9#%.,+ \t-]|var\(--[a-zA-Z_][\w-]*\))+;)+$/;

/** Tests leaf shape without expanding declarations whose source already proves it. */
export function hasOnlyDeclarations(block: Block): boolean {
  return (
    block instanceof UnreadDeclarationBlock ||
    !block.children.some((node) => node.type !== "Declaration")
  );
}

function unreadBlock(parser: BlockParser): Block | undefined {
  const closing = parser.getBlockTokenPairIndex(parser.tokenIndex);
  if (closing < 0) return;
  const start = parser.tokenEnd;
  const end = parser.getTokenStart(closing);
  if (end <= start || end - start > 4096) return;
  const source = parser.source.slice(start, end);
  if (!source.endsWith(";") || !compactDeclarations.test(source)) return;
  parser.skip(closing - parser.tokenIndex + 1);
  return new UnreadDeclarationBlock(source, css().List);
}

function nestingParser(configuration: ParserConfiguration): ParserConfiguration {
  const sheet = configuration.node.StyleSheet.parse;
  const ordinary = configuration.node.Block.parse;
  let nested = false;
  configuration.node.StyleSheet.parse = function () {
    const previous = nested;
    nested = hasNesting(this);
    try {
      return sheet.call(this);
    } finally {
      nested = previous;
    }
  };
  configuration.node.Block.parse = function (this: BlockParser, styleBlock) {
    if (
      styleBlock &&
      !this.parseValue &&
      !this.parseCustomProperty &&
      !this.getLocation(this.tokenStart, this.tokenEnd)
    ) {
      const unread = unreadBlock(this);
      if (unread) return unread;
    }
    return (nested ? block : ordinary).call(this, styleBlock);
  };
  configuration.atrule.scope.parse.block = function () {
    return this.Block(true);
  };
  // CSS-tree reads a layer nested in a style rule as rules only, without its declarations.
  configuration.atrule.layer.parse.block = function (nested = false) {
    return this.Block(nested);
  };
  return configuration;
}

/** Parses stylesheet structure using the same token stream for nesting detection and recovery. */
export function parseNestingStyleSheet(
  source: string,
  options: ParseOptions,
  report: (message: string) => void,
): CssNode {
  // Only tokenize separately when a raw delimiter count could reach the upstream
  // nesting limit, or multiline quoted text could contain a bad-string token.
  const openings = /[[({]/g;
  let count = 0;
  if (source.length >= 129) while (count < 129 && openings.test(source)) count++;
  if (count === 129 || (/["']/.test(source) && /[\n\r\f]/.test(source))) {
    const runtime = css();
    const tokens = runtime.tokenTypes;
    const stack: number[] = [];
    let exceeded = false;
    runtime.tokenize(source, (type) => {
      if (exceeded) return;
      if (type === tokens.BadString) report("Bad string");
      if (type === tokens.Function || type === tokens.LeftParenthesis)
        stack.push(tokens.RightParenthesis);
      else if (type === tokens.LeftCurlyBracket) stack.push(tokens.RightCurlyBracket);
      else if (type === tokens.LeftSquareBracket) stack.push(tokens.RightSquareBracket);
      else if (type === stack.at(-1)) stack.pop();
      exceeded = stack.length > 128;
    });
    if (exceeded) {
      const empty: CssNode = { type: "StyleSheet", children: new runtime.List<CssNode>() };
      report("CSS nesting limit exceeded");
      return empty;
    }
  }
  if (
    !options.positions &&
    options.parseRulePrelude === false &&
    options.parseAtrulePrelude === false &&
    options.parseValue === false
  ) {
    const flat = scanFlatStyleSheet(source, css().List);
    if (flat) return flat;
  }
  const first = source.indexOf("{");
  if (!source.includes("@") && (first === -1 || source.indexOf("{", first + 1) === -1))
    return css().parse(source, options);
  return (extendedParse ??= css().fork(nestingParser).parse)(source, options);
}
