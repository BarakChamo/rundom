// Compares the stylesheet errors a virtual console receives with jsdom's: broken tokens and unbalanced blocks, never invalid rules.
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import * as rundom from "@run-dom/jsdom";

type Implementation = Pick<typeof rundom, "JSDOM" | "VirtualConsole">;
const reference: Implementation = createRequire(import.meta.url)("jsdom");

/** The errors reported for each stylesheet, applied one after the other to one style element. */
function reported({ JSDOM, VirtualConsole }: Implementation, sheets: readonly string[]) {
  const virtualConsole = new VirtualConsole();
  let errors: unknown[] = [];
  virtualConsole.on("jsdomError", (error: Error) => {
    const { message, offset }: { message?: string; offset?: number } = Object(error.cause);
    errors.push([error.message, message, offset]);
  });
  const { window } = new JSDOM("<style></style>", { virtualConsole });
  const style = window.document.querySelector("style")!;
  const result = sheets.map((text) => {
    errors = [];
    style.textContent = text;
    void window.document.styleSheets[0]!.cssRules.length;
    return [text, errors];
  });
  window.close();
  return result;
}

describe("stylesheet diagnostics", () => {
  it("stays silent about invalid rules and declarations", () => {
    // Given: rules and declarations every parser drops or keeps, with balanced blocks.
    const sheets = ["p{color}", "p{color:red;}7", "@foo bar;", "#1{}", ".x:nope{}", ".md\\:x{a:b}"];
    // When: each is applied.
    const errors = reported(rundom, sheets).flatMap(([, found]) => found);
    // Then: nothing is reported.
    expect(errors).toEqual([]);
  });

  it("reports what jsdom reports for random token sequences", () => {
    // Given: 3,000 sequences of the tokens that open, close or break blocks and strings.
    const parts = [
      "{",
      "}",
      "(",
      ")",
      "[",
      "]",
      '"',
      "'",
      "/*",
      "*/",
      "\\",
      "\n",
      " ",
      "url(",
      "a",
      ":",
      ";",
      "@media ",
      "p{color:red}",
    ];
    let seed = 7;
    const random = (limit: number) => (seed = (seed * 48271) % 2147483647) % limit;
    const sheets = Array.from({ length: 3000 }, () =>
      Array.from({ length: 1 + random(9) }, () => parts[random(parts.length)]).join(""),
    );
    // When: both implementations apply them.
    // Then: they report the same errors at the same offsets.
    expect(reported(rundom, sheets)).toEqual(reported(reference, sheets));
  });
});
