// Pins that shorthands and values built from var() compute as jsdom's wherever the variable and the competing longhands are declared.
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { JSDOM } from "@run-dom/jsdom";

const require = createRequire(import.meta.url);
const reference: { JSDOM: typeof JSDOM } = require("jsdom");

/** Each shorthand, the value its variable holds, a longhand that competes with it, and reads. */
const shorthands: readonly (readonly [string, string, string, readonly string[]])[] = [
  ["margin", "3px", "margin-left:9px", ["margin-left", "margin-top"]],
  ["padding", "3px", "padding-left:9px", ["padding-left", "padding-top"]],
  ["border", "5px solid blue", "border-left-width:9px", ["border-left-width", "border-top-width"]],
  ["border-width", "3px", "border-left-width:9px", ["border-left-width", "border-top-width"]],
  ["border-radius", "3px", "border-top-left-radius:9px", ["border-top-left-radius"]],
  ["inset", "3px", "top:9px", ["top", "left"]],
  ["gap", "3px", "row-gap:9px", ["row-gap", "column-gap"]],
  ["overflow", "hidden scroll", "overflow-x:auto", ["overflow", "overflow-x", "overflow-y"]],
  ["flex", "2 3 4px", "flex-grow:7", ["flex-grow", "flex-shrink", "flex-basis"]],
  ["font", "italic 20px serif", "font-size:30px", ["font-size", "font-style", "margin-top"]],
  ["background", "red", "background-repeat:no-repeat", ["background-color", "background-repeat"]],
  ["outline", "5px solid blue", "outline-width:9px", ["outline-style", "outline-width"]],
  ["transition", "opacity 3s", "transition-duration:9s", ["transition-duration"]],
  [
    "text-decoration",
    "underline red",
    "text-decoration-line:none",
    ["text-decoration", "text-decoration-line", "text-decoration-color"],
  ],
];

/** Pages that declare the variable `v`, the shorthand `s` and the longhand `l` in turn. */
function pages(v: string, s: string, l: string): string[] {
  return [
    `<style>p{${v};${s}}</style><p>`,
    `<style>p{${v}}p{${s}}</style><p>`,
    `<style>div{${v}}p{${s}}</style><p>`,
    `<style>p{${s}}</style><p style="${v}">`,
    `<style>p{${v}}</style><p style="${s}">`,
    `<style>p{${v};${s};${l}}</style><p>`,
    `<style>p{${v};${l};${s}}</style><p>`,
    `<style>p{${v};${l}!important;${s}}</style><p>`,
    `<style>div{${v}}</style><p style="${s};${l}">`,
    `<style>div{${v}}</style><p style="${l}!important;${s}">`,
    `<style>div{${v}}*{${l}}p{${s}}</style><p>`,
    `<style>div{${v}}p{${s}}#p{${l}}</style><p>`,
    `<style>*{${l}}p{${s}}</style><p>`,
    `<style>div{${v}}p{${s}}p{${l}}</style><p>`,
    `<style>div{${v}}p{${l}}p{${s}}</style><p>`,
    `<style>div{${v}}*{${l}}</style><p style="${s}">`,
    `<style>p{all:unset}p{${v};${s}}</style><p>`,
    `<style>.a{margin-block-start:5px}p{${v};${s}}</style><p>`,
  ].map((page) => page.replace(/<p(.*)>$/, '<div><p id="p"$1></p></div>'));
}

function computed(Implementation: typeof JSDOM, page: string, names: readonly string[]): string[] {
  const { window } = new Implementation(`<!doctype html>${page}`);
  try {
    const element = window.document.querySelector("#p");
    if (!element) throw new Error("The page has no #p");
    const style = window.getComputedStyle(element);
    return names.map((name) => `${name}: ${style.getPropertyValue(name)}`);
  } finally {
    window.close();
  }
}

describe("shorthands awaiting var()", () => {
  it.each(shorthands)("computes %s as jsdom does", (name, value, longhand, reads) => {
    // Given: the variable, the shorthand and a competing longhand, in one or several blocks
    for (const page of pages(`--v:${value}`, `${name}:var(--v)`, longhand))
      // When: the element's computed longhands are read
      // Then: they equal jsdom's
      expect(computed(JSDOM, page, reads), page).toEqual(computed(reference.JSDOM, page, reads));
  });

  it.each([
    ["a function in the shorthand", "margin:if(style(--n: 1): 1px 2px; else: 3px)"],
    ["a function in its variable", "--v:if(style(--n: 1): 1px 2px; else: 3px);margin:var(--v)"],
    ["a missing variable", "font:var(--none)"],
    ["a cycle", "--v:var(--v);margin:var(--v)"],
    ["a keyword", "--v:inherit;margin:var(--none, inherit)"],
    ["a fallback", "margin:var(--none, 1px var(--none, 2px))"],
    ["text the shorthand rejects", "--v:3px 4px 5px 6px 7px;margin:var(--v)"],
  ])("computes %s as jsdom does", (_, declarations) => {
    // Given: a parent with such a shorthand, a unitless line height above it, and a child
    const page = `<style>html{line-height:2}div{--n:1;${declarations}}</style><div id="p"><h1></h1></div>`;
    const reads = ["margin-left", "margin-top", "font-size", "line-height"];
    // When: the parent's and the child's values are read
    // Then: they equal jsdom's
    expect(computed(JSDOM, page, reads)).toEqual(computed(reference.JSDOM, page, reads));
    const child = page.replace(' id="p"', "").replace("<h1>", '<h1 id="p">');
    expect(computed(JSDOM, child, reads)).toEqual(computed(reference.JSDOM, child, reads));
  });

  it("follows edits to a rule that holds one", () => {
    // Given: a rule with a shorthand awaiting substitution whose element was read
    const { window } = new JSDOM(`<style>:root{--v:3px}p{margin:var(--v)}</style><p>`);
    const element = window.document.querySelector("p");
    const rule = window.document.styleSheets[0]?.cssRules[1];
    if (!element || !(rule instanceof window.CSSStyleRule)) throw new Error("The page is wrong");
    const read = () => {
      const style = window.getComputedStyle(element);
      return [style.display, style.getPropertyValue("margin-left")];
    };
    expect(read()).toEqual(["block", "3px"]);
    // When: the rule gains a declaration and then replaces the shorthand
    rule.style.display = "grid";
    const added = read();
    rule.style.setProperty("margin", "7px");
    // Then: each read sees the edit
    expect(added).toEqual(["grid", "3px"]);
    expect(read()).toEqual(["grid", "7px"]);
    window.close();
  });

  it("falls back to initial values, not to a weaker rule, when the variable is missing", () => {
    // Given: a weaker rule's longhand below a shorthand that cannot be substituted
    const page = `<style>*{overflow-x:scroll}p{overflow:var(--none)}</style><p id="p">`;
    // When: the computed value is read
    // Then: the weaker declaration does not show through
    expect(computed(JSDOM, page, ["overflow-x"])).toEqual(["overflow-x: visible"]);
  });

  it("keeps an important background-repeat under a later background", () => {
    // Given: an important longhand and a later normal shorthand without variables
    const page = `<style>p{background-repeat:no-repeat!important;background:red}</style><p id="p">`;
    // When: both are read
    // Then: the important part stays
    expect(computed(JSDOM, page, ["background-repeat", "background-color"])).toEqual([
      "background-repeat: no-repeat",
      "background-color: rgb(255, 0, 0)",
    ]);
  });
});

describe("tokens joined by var()", () => {
  it.each([
    ["width", "--a:5", "var(--a)px"],
    ["width", "--a:5px", "var(--a)"],
    ["width", "--a:1;--b:5px", "var(--a)var(--b)"],
    ["color", "--a:re", "var(--a)d"],
    ["color", "--a:/**/", "var(--a)red"],
    ["color", "--a:/**/", "red var(--a)"],
    ["margin-left", "--a:-", "var(--a)5px"],
    ["width", "--a:/* x */", "var(--none,/**/)5px"],
  ])("does not fuse them in %s with %s as %s", (name, variables, value) => {
    // Given: substituted text that stands next to another token
    const page = `<style>p{${variables};${name}:${value}}</style><p id="p">`;
    // When: the property is read
    // Then: the tokens stay apart, as in jsdom
    expect(computed(JSDOM, page, [name])).toEqual(computed(reference.JSDOM, page, [name]));
  });
});
