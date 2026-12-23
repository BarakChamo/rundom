// Finds the syntax errors jsdom reports for a stylesheet: broken tokens and unbalanced blocks, never invalid rules.
import { createRequire } from "node:module";
import { remembered } from "./bounded-cache.js";

const require = createRequire(import.meta.url);

// Whole strings, comments, escapes and plain url() tokens are skipped; a lone opener of one is broken.
const token =
  /"(?:[^"\\\n\r\f]|\\[^])*"|'(?:[^'\\\n\r\f]|\\[^])*'|\/\*[^]*?\*\/|\\[^\n\r\f]|url\([ \t\n\r\f]*(?:[^"'()\\ \t\n\r\f][^"'()\\ \t\n\r\f]*[ \t\n\r\f]*)?\)|url\([ \t\n\r\f]*(?=[^"' \t\n\r\f])|["'\\]|\/\*|[{}()[\]]/gi;
const closers = new Map([
  ["{", "}"],
  ["(", ")"],
  ["[", "]"],
]);
/** Blocks nested deeper than this are left to the reference parser, which has a limit of its own. */
const depthLimit = 32;

function isWellFormed(text: string): boolean {
  const open: string[] = [];
  for (const [match] of text.matchAll(token)) {
    const closer = closers.get(match);
    if (closer) {
      if (open.push(closer) > depthLimit) return false;
    } else if (match.length > 1) {
      // An unfinished comment or a url() with a broken body.
      if (match === "/*" || (/^url/i.test(match) && !match.endsWith(")"))) return false;
    } else if (match !== open.pop()) return false;
  }
  return open.length === 0;
}

const wellFormed = new Map<string, boolean>();

/** The errors to report for a stylesheet's text, in source order. */
export function stylesheetErrors(text: string): readonly SyntaxError[] {
  const isShort = text.length <= 4096;
  if (isShort ? remembered(wellFormed, text, 256, () => isWellFormed(text)) : isWellFormed(text))
    return [];
  const {
    parseStyleSheetSyntax,
  }: {
    parseStyleSheetSyntax(text: string, onError: (error: SyntaxError) => void): unknown;
  } = require("rundom-css-reference/lib/jsdom/living/css/parse/parser.js");
  const errors: SyntaxError[] = [];
  parseStyleSheetSyntax(text, (error) => errors.push(error));
  return errors;
}
