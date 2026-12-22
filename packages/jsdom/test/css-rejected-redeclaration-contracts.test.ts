// Pins that a declaration with an invalid value leaves its block untouched, as in jsdom.
import { createRequire } from "node:module";
import { JSDOM } from "@run-dom/jsdom";
import { describe, expect, it } from "vitest";

const { JSDOM: Reference }: { JSDOM: typeof JSDOM } = createRequire(import.meta.url)("jsdom");

/** Reads a block's text and computed values as a rule and as a style attribute. */
function read(Constructor: typeof JSDOM, block: string) {
  const { window } = new Constructor(`<!doctype html><style>p{${block}}</style><p></p><b></b>`);
  const { document } = window;
  const paragraph = document.querySelector("p")!;
  const bold = document.querySelector("b")!;
  bold.setAttribute("style", block);
  const rule = document.styleSheets[0]!.cssRules[0] as unknown as { style: { cssText: string } };
  const names = [
    "margin-left",
    "padding-left",
    "padding-top",
    "color",
    "width",
    "background-color",
  ];
  const result = {
    rule: rule.style.cssText,
    attribute: bold.style.cssText,
    computed: [paragraph, bold].map((element) =>
      names.map((name) => window.getComputedStyle(element).getPropertyValue(name)),
    ),
  };
  window.close();
  return result;
}

describe("CSS declaration blocks with a rejected redeclaration", () => {
  it.each([
    "margin-left:1px;margin-inline-start:2px;margin-left:bogus",
    "padding:1px;padding-inline:4px;padding:bogus",
    "color:red;width:1px;color:bogus;height:2px",
    "color:red !important;width:1px;color:bogus !important",
    "margin:1px;color:red;margin:1px bogus",
    "margin-left:3px;color:red;margin:bogus",
    "background:red;color:blue;background:bogus(1)",
    "--a:1;color:red;--a:2",
    "color:red;width:1px;color:blue",
    "margin:1px;color:red;margin:2px",
    "margin-left:4px !important;margin:1px;color:red;margin:2px",
  ])("should store %s as jsdom does", (block) => {
    // Given: a block that declares a property again, validly or not
    // When: it is read as a rule and as a style attribute
    // Then: order, values and computed style equal jsdom's
    expect(read(JSDOM, block)).toEqual(read(Reference, block));
  });
});
