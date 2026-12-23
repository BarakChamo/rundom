// Chooses the color scheme that system colors, light-dark() and prefers-color-scheme use.
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

export type ColorScheme = "light" | "dark";
/** `used` picks an element's colors; `preferred` is what media queries and nested frames observe. */
export type ColorSchemeChoice = { readonly used: ColorScheme; readonly preferred: ColorScheme };
/** The page's own choice, and the preference that elements naming their own schemes choose by. */
export type ColorSchemes = { readonly page: ColorSchemeChoice; readonly preference: ColorScheme };
export const lightSchemes: ColorSchemes = {
  page: { used: "light", preferred: "light" },
  preference: "light",
};

function isColorScheme(name: string): name is ColorScheme {
  return name === "light" || name === "dark";
}

/** The reader's preference if `supported` (a `color-scheme` value) lists it, else the first it lists. */
export function chooseColorScheme(supported: string, preference: ColorScheme): ColorSchemeChoice {
  const schemes = supported.toLowerCase().split(/\s+/).filter(isColorScheme);
  const [first] = schemes;
  // Media queries and nested frames still observe the preference when elements use the UA default.
  if (!first) return { used: "light", preferred: preference };
  const used = schemes.includes(preference) ? preference : first;
  return { used, preferred: used };
}

/** The schemes a `<meta name="color-scheme">` content lists; undefined when it is not a valid value. */
export function parsePageColorSchemes(content: string): string | undefined {
  const {
    parseGrammar,
  }: {
    parseGrammar(text: string, grammar: string): object;
  } = require("rundom-css-reference/lib/jsdom/living/css/parse/parser.js");
  const {
    isFailure,
  }: {
    isFailure(value: object): boolean;
  } = require("rundom-css-reference/lib/jsdom/living/css/values/value.js");
  return isFailure(parseGrammar(content, "<'color-scheme'>")) ? undefined : content;
}
