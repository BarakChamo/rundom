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
  ["color: red !\\49 mportant; color: blue", "color: red !important;"],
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
  [
    "@scope (.a) to (> .b, ~ c) { left: 0 } @scope (> .a) { left: 0 }",
    ["@scope (.a) to (> .b, ~ c) {\n  left: 0px;\n}"],
  ],
  ["@media all { left: 0; b { top: 0 } }", ["@media all {\n  b { top: 0px; }\n}"]],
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

  it.each([
    ["margin-left: 1px; margin-inline-start: 2px; color: red", "margin-left", "3px"],
    ["padding-left: 1px; padding-inline-start: 2px", "padding", "3px"],
    ["inset: 1px; inset-inline: 2px", "inset", "3px"],
  ])("lets a write outrank the logical counterpart after it in %j", (block, name, value) => {
    // Given: a physical declaration that a later flow-relative one overrides.
    target.style.cssText = block;
    // When: the physical one is written again.
    target.style.setProperty(name, value);
    // Then: it moves behind its counterpart and wins the cascade.
    expect(target.style[target.style.length - 1]).not.toMatch(/inline/);
    const side = name === "inset" ? "left" : `${name.split("-")[0]}-left`;
    expect(dom.window.getComputedStyle(target).getPropertyValue(side)).toBe(value);
  });

  it("keeps every declaration of a scope's own block", () => {
    // Given: the computed value of each property as declarations, which only `all` abbreviates.
    const all = dom.window.getComputedStyle(document.documentElement!);
    const text = Array.from(all, (name) => `${name}: ${all.getPropertyValue(name ?? "")}`).join(
      ";",
    );
    // When: they are declared directly inside @scope.
    document.querySelector("style")!.textContent = `@scope (p) { ${text} }`;
    const scope: unknown = document.styleSheets[0]!.cssRules[0];
    const rules: unknown = Reflect.get(Object(scope), "cssRules");
    const style: unknown = Reflect.get(Object(Reflect.get(Object(rules), 0)), "style");
    // Then: each one can be read back.
    expect(style).toHaveProperty("length", all.length);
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

  it("knows which pseudo-elements take a selector after them", () => {
    // Given/When/Then: supported pseudo-elements match nothing, and misplaced ones throw.
    for (const selector of ["::checkmark", "::picker-icon", "::slotted(*)::checkmark"])
      expect(document.querySelector(selector)).toBeNull();
    for (const selector of ["::checkmark *", "::checkmark::before", "::unknown"])
      expect(() => document.querySelector(selector)).toThrow(dom.window.DOMException);
  });

  it("exposes this Window's interfaces for rules inside @function", () => {
    // Given: a function with a conditional group.
    document.querySelector("style")!.textContent =
      "@function --f() { result: 1px; @media (width > 1px) { result: 2px } }";
    // When: its children are read.
    const children: unknown = Reflect.get(document.styleSheets[0]!.cssRules[0]!, "cssRules");
    const media: unknown = Reflect.get(Object(children), 1);
    // Then: they are ordinary CSSOM objects.
    expect(children).toBeInstanceOf(dom.window.CSSRuleList);
    expect(media).toBeInstanceOf(dom.window.CSSMediaRule);
    expect(Reflect.get(Object(media), "media")).toBeInstanceOf(dom.window.MediaList);
  });
});

describe.each([
  { name: "RunDOM", Constructor: JSDOM },
  { name: "jsdom", Constructor: reference.JSDOM },
])("$name registered custom properties", ({ Constructor }) => {
  const property = (name: string, initial: string, syntax = "<length>", inherits = false) =>
    `@property ${name} { syntax: "${syntax}"; inherits: ${inherits}; initial-value: ${initial} }`;

  it("registers @property from a shadow tree while its host is connected", () => {
    // Given: a computed style read before any registration.
    const { window: w } = new Constructor("<p style='--n: calc(1px + 1px)'></p>");
    const { document } = w;
    const value = (name: string) =>
      w.getComputedStyle(document.querySelector("p")!).getPropertyValue(name);
    expect(value("--n")).toBe("calc(1px + 1px)");
    // When: a closed shadow tree declares the property.
    const host = document.createElement("div");
    host.attachShadow({
      mode: "closed",
    }).innerHTML = `<style>${property("--n", "0px")}${property("--only", "7px")}</style>`;
    document.body!.append(host);
    // Then: the document sees it, only as long as the tree is connected.
    expect([value("--n"), value("--only")]).toEqual(["2px", "7px"]);
    host.remove();
    expect([value("--n"), value("--only")]).toEqual(["calc(1px + 1px)", ""]);
    document.body!.append(host);
    expect(value("--only")).toBe("7px");
    w.close();
  });

  it("registers a rule inserted into or adopted by a shadow tree", () => {
    // Given: shadow trees without registrations, already read.
    const { window: w } = new Constructor("<div></div><section></section>");
    const { document } = w;
    const value = (name: string) => w.getComputedStyle(document.body!).getPropertyValue(name);
    const inserted = document.querySelector("div")!.attachShadow({ mode: "open" });
    inserted.innerHTML = "<style>b { color: red }</style>";
    const adopting = document.querySelector("section")!.attachShadow({ mode: "open" });
    expect([value("--a"), value("--b")]).toEqual(["", ""]);
    // When/Then: each later edit registers.
    inserted.styleSheets[0]!.insertRule(property("--a", "3px"));
    expect(value("--a")).toBe("3px");
    const sheet = new w.CSSStyleSheet();
    sheet.replaceSync(property("--b", "4px"));
    adopting.adoptedStyleSheets = [sheet];
    expect(value("--b")).toBe("4px");
    adopting.adoptedStyleSheets = [];
    expect(value("--b")).toBe("");
    inserted.append(
      Object.assign(document.createElement("style"), { textContent: property("--c", "5px") }),
    );
    expect(value("--c")).toBe("5px");
    w.close();
  });

  it("resolves an initial URL against the base at registration", () => {
    // Given: a base element that changes after registration.
    const { window: w } = new Constructor("<base href='https://a.test/first/'>");
    const { document } = w;
    w.CSS.registerProperty({
      name: "--u",
      syntax: "<url>",
      inherits: false,
      initialValue: "url(x.png)",
    });
    // When: the base moves.
    document.querySelector("base")!.setAttribute("href", "https://a.test/second/");
    // Then: the initial value keeps the first base.
    expect(w.getComputedStyle(document.body!).getPropertyValue("--u")).toBe(
      'url("https://a.test/first/x.png")',
    );
    w.close();
  });

  it("inherits a registered value that a large theme block carries", () => {
    // Given: enough custom properties for the inherited block to be packed.
    const tokens = (prefix: string, count: number) =>
      Array.from({ length: count }, (_, index) => `--${prefix}${index}: ${index}`).join(";");
    const { window: w } = new Constructor(
      `<style>${property("--l", "0px", "<length>", true)}
      :root { ${tokens("r", 13)} } #p { ${tokens("p", 20)}; --l: 4em }</style>
      <div id="p"><i></i></div>`,
    );
    // When: a descendant reads the registered property.
    const computed = w.getComputedStyle(w.document.querySelector("i")!);
    // Then: it is the parent's computed length.
    expect(computed.getPropertyValue("--l")).toBe("64px");
    w.close();
  });
});
