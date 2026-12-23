// Compares CSS rule text, rule editing errors and stylesheet ownership with the pinned jsdom.
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { JSDOM } from "@run-dom/jsdom";
const require = createRequire(import.meta.url);
const reference: { JSDOM: typeof JSDOM } = require("jsdom");

const css = `
  @import url("data:text/css,") screen and (foo: layer(bar));
  @namespace x url("urn:x");
  @namespace y url("urn:y") trailing;
  @namespace url("urn:z") trailing;
  x|a { color: red } y|b { color: red } :is(y|c) { color: red } *|d, [y|e] { color: red }
  f { y|g { color: red } > x|h { color: red } }
  @scope (x|a) to (*.b) { c { color: red } }
  @scope (y|a) { c { color: red } }
  @media { a { color: red } }
  @keyframes empty {}
  @keyframes move {
    from { left: 0; color: red !important; animation-name: a; animation-timing-function: linear }
    50% {}
  }
  @container card style(--a: 1) and (min-width: 1px) { a { color: red } }
`;

const nameOf = (action: () => unknown): string => {
  try {
    action();
    return "none";
  } catch (error) {
    return error && typeof error === "object" && "name" in error ? String(error.name) : "unnamed";
  }
};

describe.each([
  { name: "RunDOM", Constructor: JSDOM },
  { name: "jsdom", Constructor: reference.JSDOM },
])("$name CSS rules", ({ Constructor }) => {
  it("serializes the rules it keeps and drops the invalid ones", () => {
    // Given: a sheet of valid rules, invalid preludes and undeclared namespace prefixes.
    const dom = new Constructor(`<style>${css}</style>`);
    try {
      const sheet = dom.window.document.styleSheets[0]!;
      // When/Then: only valid rules remain, in canonical text.
      expect(Array.from(sheet.cssRules, (rule) => rule!.cssText)).toEqual([
        '@import url("data:text/css,") screen and (foo: layer(bar));',
        '@namespace x url("urn:x");',
        "x|a { color: red; }",
        ":is(y|c) { color: red; }",
        "f {\n  & > x|h { color: red; }\n}",
        "@scope (x|a) to (.b) {\n  c { color: red; }\n}",
        "@media  {\n  a { color: red; }\n}",
        "@keyframes empty {\n}",
        "@keyframes move {\n0% { left: 0px; animation-timing-function: linear; }\n50% { }\n}",
        "@container card style(--a: 1) and (min-width: 1px) {\n  a { color: red; }\n}",
      ]);
    } finally {
      dom.window.close();
    }
  });

  it("reads the descriptors of @font-palette-values", () => {
    // Given: a palette with a valid name, an invalid descriptor value, and one with a bad name.
    const dom = new Constructor(`<style>
      @font-palette-values --p { font-family: A, "B c"; base-palette: -1; override-colors: 0 RED }
      @font-palette-values bad { font-family: A }
    </style>`);
    try {
      const { cssRules } = dom.window.document.styleSheets[0]!;
      // When/Then
      expect(cssRules.length).toBe(1);
      expect(cssRules[0]).toBeInstanceOf(dom.window.CSSFontPaletteValuesRule);
      const read = (name: string): unknown => Reflect.get(Object(cssRules[0]), name);
      expect(
        ["type", "name", "fontFamily", "basePalette", "overrideColors", "cssText"].map(read),
      ).toEqual([
        0,
        "--p",
        "A, B c",
        "",
        "0 red",
        "@font-palette-values --p { font-family: A, B c; override-colors: 0 red; }",
      ]);
    } finally {
      dom.window.close();
    }
  });

  it("rejects invalid edits with the Window's own exceptions", () => {
    // Given: rules whose edits reach three different grammars.
    const dom = new Constructor("<style>@page {} @function --f() {} a {}</style>");
    try {
      const { document, DOMException } = dom.window;
      const sheet = document.styleSheets[0]!;
      const [page, custom] = Array.from(sheet.cssRules);
      if (!(page instanceof dom.window.CSSPageRule)) throw new Error("Expected a page rule");
      if (!(custom instanceof dom.window.CSSGroupingRule)) throw new Error("Expected a group");
      // When/Then: each failure has the specified name and realm.
      expect(nameOf(() => page.insertRule("color: red"))).toBe("SyntaxError");
      expect(nameOf(() => custom.deleteRule(3))).toBe("IndexSizeError");
      expect(() => page.insertRule("color: red")).toThrow(DOMException);
      expect(nameOf(() => sheet.insertRule("q|a {}"))).toBe("SyntaxError");
      expect(nameOf(() => Reflect.apply(sheet.media.deleteMedium, sheet.media, []))).toBe(
        "TypeError",
      );
      expect(nameOf(() => Reflect.apply(sheet.media.appendMedium, sheet.media, []))).toBe(
        "TypeError",
      );
      expect(sheet.cssRules).toHaveLength(3);
    } finally {
      dom.window.close();
    }
  });

  it("returns replacement promises of the sheet's realm", async () => {
    // Given: a Window with its own JavaScript realm.
    const dom = new Constructor("", { runScripts: "outside-only" });
    try {
      const sheet = new dom.window.CSSStyleSheet();
      const { document } = dom.window;
      document.head!.append(document.createElement("style"));
      const attached = document.styleSheets[0]!;
      const RealmPromise = dom.window.eval("Promise") as PromiseConstructor;
      // When: one replacement succeeds and one is refused.
      const replaced = sheet.replace("a {}");
      const refused = attached.replace("a {}");
      // Then: both are promises that scripts of that Window recognize.
      expect(replaced).toBeInstanceOf(RealmPromise);
      expect(refused).toBeInstanceOf(RealmPromise);
      expect(await replaced).toBe(sheet);
      await expect(refused).rejects.toMatchObject({ name: "NotAllowedError" });
    } finally {
      dom.window.close();
    }
  });

  it("ties a sheet to its owner's connection and source edits", () => {
    // Given: a style element whose rules were edited through CSSOM.
    const dom = new Constructor("<style></style><p></p>");
    try {
      const { document, StyleSheet } = dom.window;
      const style = document.querySelector("style")!;
      const color = () => dom.window.getComputedStyle(document.querySelector("p")!).color;
      document.styleSheets[0]!.insertRule("p { color: green }");
      // When: an empty element receives an empty source, nothing is parsed again.
      style.textContent = "";
      expect(color()).toBe("rgb(0, 128, 0)");
      // Then: a child insertion parses again and removal drops the owner.
      style.append("");
      expect(color()).toBe("rgb(0, 0, 0)");
      const sheet = document.styleSheets[0]!;
      expect(sheet.ownerNode).toBe(style);
      style.remove();
      expect(sheet.ownerNode).toBeNull();
      expect(Object.hasOwn(StyleSheet.prototype, "disabled")).toBe(true);
      expect(Object.hasOwn(sheet, "disabled")).toBe(false);
    } finally {
      dom.window.close();
    }
  });

  it("fires inline style load events before the Window's", async () => {
    // Given: a parser script that observes both kinds of load event.
    const dom = new Constructor(
      `<script>
        window.order = [];
        addEventListener("load", () => order.push("window"));
      </script>
      <style onload="order.push('empty')"></style>
      <style onload="order.push('rules')">a {}</style>
      <script>document.styleSheets.length</script>`,
      { runScripts: "dangerously" },
    );
    try {
      // When: the document finishes loading.
      await new Promise((resolve) => dom.window.addEventListener("load", resolve));
      // Then: the stylesheets delayed it.
      expect(Reflect.get(dom.window, "order")).toEqual(["empty", "rules", "window"]);
    } finally {
      dom.window.close();
    }
  });
});
