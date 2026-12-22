// Pins that vendor pseudo-class text inside a selector's strings and comments never makes the selector invalid, as in jsdom.
import { createRequire } from "node:module";
import { JSDOM } from "@run-dom/jsdom";
import { describe, expect, it } from "vitest";

const { JSDOM: Reference }: { JSDOM: typeof JSDOM } = createRequire(import.meta.url)("jsdom");

describe("vendor pseudo-class text in selectors", () => {
  const apply = (Constructor: typeof JSDOM, selector: string) => {
    const { window } = new Constructor("<!doctype html><style></style>");
    const sheet = window.document.styleSheets[0]!;
    try {
      sheet.insertRule(`${selector}{color:red}`);
      return (sheet.cssRules[0] as unknown as { selectorText: string }).selectorText;
    } catch (error) {
      return (error as Error).name;
    } finally {
      window.close();
    }
  };
  it.each([
    'div[style*="display:-ms-flexbox"]',
    "a[href=':-o-x']",
    "p/* :-moz-x */",
    "p:-moz-x",
    "p, a:-ms-clear",
  ])("should treat %s as jsdom does", (selector) => {
    // Given: a selector with vendor pseudo text in a string, a comment or as a real pseudo-class
    // When: it is inserted as a rule
    // Then: it is accepted, serialized or rejected as in jsdom
    expect(apply(JSDOM, selector)).toBe(apply(Reference, selector));
  });
});
