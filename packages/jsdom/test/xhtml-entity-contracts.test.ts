// Pins which named entities an XML document resolves: its own declarations, and HTML's set under the XHTML doctypes.
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { JSDOM } from "@run-dom/jsdom";
const require = createRequire(import.meta.url);
const reference: Pick<typeof import("@run-dom/jsdom"), "JSDOM"> = require("jsdom");

/** Parses `markup` as XHTML in one implementation and returns the root's text, or the error name. */
function text(Constructor: typeof JSDOM, markup: string): string {
  try {
    const { window } = new Constructor(markup, { contentType: "application/xhtml+xml" });
    const value = window.document.documentElement?.textContent ?? "";
    window.close();
    return value;
  } catch (error) {
    return error instanceof Error ? `throws ${error.name}` : "throws";
  }
}

const publicIds = [
  "-//W3C//DTD XHTML 1.0 Transitional//EN",
  "-//W3C//DTD XHTML 1.1//EN",
  "-//W3C//DTD XHTML 1.0 Strict//EN",
  "-//W3C//DTD XHTML 1.0 Frameset//EN",
  "-//W3C//DTD XHTML Basic 1.0//EN",
  "-//W3C//DTD XHTML 1.1 plus MathML 2.0//EN",
  "-//W3C//DTD XHTML 1.1 plus MathML 2.0 plus SVG 1.1//EN",
  "-//W3C//DTD MathML 2.0//EN",
  "-//WAPFORUM//DTD XHTML Mobile 1.0//EN",
  "-//WAPFORUM//DTD XHTML Mobile 1.1//EN",
  "-//WAPFORUM//DTD XHTML Mobile 1.2//EN",
  "-//W3C//DTD XHTML 1.0 strict//EN",
  "-//X//DTD other//EN",
];
const body = `<html xmlns="http://www.w3.org/1999/xhtml"><p>&Aacute;&nbsp;&copy;&NotEqualTilde;</p></html>`;

describe("XHTML named entities", () => {
  it.each(publicIds)("should resolve HTML's entities under %s exactly when jsdom does", (id) => {
    // Given: an XHTML document with that public identifier and HTML entity references
    const markup = `<!DOCTYPE html PUBLIC "${id}" "about:legacy">${body}`;
    // When/Then: both implementations give the same text or the same parse error
    expect(text(JSDOM, markup)).toBe(text(reference.JSDOM, markup));
  });

  it("should resolve HTML's entities under the XHTML Strict doctype", () => {
    // Given/When: the document from the HTML Standard's XHTML parsing section
    const markup = `<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Strict//EN" "x">${body}`;
    // Then: the references become their characters
    expect(text(JSDOM, markup)).toBe("Á ©≂̸");
  });

  it.each([
    `<!DOCTYPE html>`,
    ``,
    `<!DOCTYPE html [<!ENTITY Aacute "own"> <!ENTITY nbsp 'single'> <!ENTITY copy   "spaced"   > <!ENTITY NotEqualTilde "">]>`,
    `<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.1//EN" "x" [<!ENTITY Aacute "own"><!ENTITY Aacute "second">]>`,
    `<!DOCTYPE html PUBLIC '-//W3C//DTD XHTML 1.1//EN' 'x' [<!ENTITY\tnbsp\n'tab'>]>`,
  ])("should give a document's own declarations the precedence jsdom gives them: %s", (doctype) => {
    // Given: a doctype with or without an internal subset
    // When/Then: both implementations give the same text or the same parse error
    expect(text(JSDOM, doctype + body)).toBe(text(reference.JSDOM, doctype + body));
  });
});
