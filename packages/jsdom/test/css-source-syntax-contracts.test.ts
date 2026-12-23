// Checks which declarations and rules survive parsing, how custom property source is kept, and how
// it substitutes, against the pinned jsdom.
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { JSDOM } from "@run-dom/jsdom";
const require = createRequire(import.meta.url);
const reference: { JSDOM: typeof JSDOM } = require("jsdom");

// [authored inline style, its serialization]
const inline = [
  ["--a\\ b: red; --\\61 c: green; --0: x", "--a\\ b: red; --ac: green; --0: x;"],
  ["--: red; color: red", "color: red;"],
  ["--empty:; --blank: ; left: 1px", "--empty: ; --blank: ; left: 1px;"],
  ["--empty:; margin: 1px", "--empty: ; margin: 1px;"],
  ["--x: a\r\n\nb", "--x: a\r\n\nb;"],
  ["width: 3px; color: red !invalid; height: 4px", "width: 3px; height: 4px;"],
  ["content: 'bad\n; --x: 'bad\n; color: red", "color: red;"],
  ["--x: a ] b; --z: {a}", "--z: {a};"],
  ["background: green; background: var(--p)", "background: var(--p);"],
  ["color: red; color: var(--x) {}", "color: red;"],
  ["color: {} var(--x); left: 1px", "left: 1px;"],
] as const;

// [stylesheet, the text of the rules it keeps]
const sheets = [
  [".a {} --x:hover {} .b {}", [".a { }", ".b { }"]],
  ["#1 {} #-2 {} #--3 {} #a {}", ["#--3 { }", "#a { }"]],
  [".a { color: x {}; left: 2px }", [".a { left: 2px; }"]],
  [".a { left: 3px; b:hover { top: 0 } }", [".a {\n  left: 3px;\n  & b:hover { top: 0px; }\n}"]],
  [".a { @layer l { --x: ; left: 0 } }", [".a {\n  @layer l {\n  --x: ; left: 0px;\n}\n}"]],
  [".a { --x: foo\\", [".a { --x: foo\uFFFD; }"]],
] as const;

// [inline style of the target, property, computed value]; its parent declares --kept and --u.
const computed = [
  [
    "--n: 1111111111111111111111111; --x: a/**/var(--n)/**/b",
    "--x",
    "a/**/1111111111111111111111111/**/b",
  ],
  ["--a: a\u00a0; --x: var(--a)b", "--x", "a\u00a0/**/b"],
  ["--kept: var(--missing, inherit)", "--kept", "green"],
  ["--name: --value; --value: 7px; margin-left: var(var(--name))", "margin-left", "7px"],
  ["--x: \u00a0value\u2003", "--x", "\u00a0value\u2003"],
  ["--a\\ b: 4px; padding-left: var(--a\\ b)", "padding-left", "4px"],
  [
    "--l: 3px dotted red; --w: 1px; border-left: var(--l); border-width: var(--w); border-left: var(--l)",
    "border-left-width",
    "3px",
  ],
] as const;

describe.each([
  { name: "RunDOM", Constructor: JSDOM },
  { name: "jsdom", Constructor: reference.JSDOM },
])("$name CSS source syntax", ({ Constructor }) => {
  const dom = new Constructor(
    '<style></style><div style="--kept: green"><p id="target"></p></div>',
  );
  const { document } = dom.window;
  const target = document.querySelector("p")!;

  it.each(inline)("serializes the inline style %j", (source, expected) => {
    // Given/When: a whole block is assigned.
    target.style.cssText = source;
    // Then: valid declarations remain, and the text parses back to itself.
    expect(target.style.cssText).toBe(expected);
    target.style.cssText = expected;
    expect(target.style.cssText).toBe(expected);
  });

  it.each(sheets)("keeps the valid rules of %j", (source, expected) => {
    // Given/When: the sheet is parsed.
    document.querySelector("style")!.textContent = source;
    // Then: broken preludes and declarations are gone.
    const rules = Array.from(document.styleSheets[0]!.cssRules, (rule) => rule!.cssText);
    expect(rules).toEqual(expected);
  });

  it.each(computed)("computes %j", (source, property, expected) => {
    // Given/When: the declarations substitute.
    target.style.cssText = source;
    // Then: tokens keep their spelling and never merge.
    expect(dom.window.getComputedStyle(target).getPropertyValue(property)).toBe(expected);
  });

  it("reads custom property names as strings, not CSS source", () => {
    // Given: names whose characters need escapes in CSS.
    const { style } = target;
    style.cssText = "";
    // When: they are written through CSSOM.
    style.setProperty("--a b", "red");
    style.setProperty("--a\\", "green", "important");
    style.setProperty("--", "blue");
    // Then: only the serialization escapes them.
    expect([style[0], style[1], style.length]).toEqual(["--a b", "--a\\", 2]);
    expect(style.getPropertyPriority("--a\\")).toBe("important");
    expect(style.cssText).toBe("--a\\ b: red; --a\\\\: green !important;");
    expect(style.removeProperty("--a b")).toBe("red");
  });

  it("requires an identifier in an ID selector", () => {
    // Given/When/Then: numeric hashes throw, except where a selector list forgives them.
    for (const selector of ["#1", "#-2", "a#1", ":not(#1)"])
      expect(() => document.querySelector(selector)).toThrow(dom.window.DOMException);
    for (const selector of ["#--3", "#\\31 ", ":is(#1)"])
      expect(document.querySelector(selector)).toBeNull();
  });
});
