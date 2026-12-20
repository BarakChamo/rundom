// Pins that author style rules match ids and class names ASCII case-insensitively in quirks-mode documents (no doctype child, as jsdom 31.3.0 defines `compatMode`), case-sensitively otherwise, and that attribute selectors keep their own case rules.
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { JSDOM } from "@run-dom/jsdom";

const require = createRequire(import.meta.url);
const reference: { JSDOM: typeof JSDOM } = require("jsdom");

type Window = JSDOM["window"];

const sheet = `<style>
  .BAR { margin-left: 1px }
  #FOO { margin-top: 2px }
  [class=BAR] { padding-left: 3px }
  div.Baz > span { color: rgb(1, 2, 3) }
  :is(.QUX, #none) { opacity: 0.5 }
  .ok { margin-bottom: 4px }
</style>`;
const body = `<div class=bar id=foo><span>x</span></div><div class="baz qux"><span>y</span></div><p class=OK>z</p>`;

function read(window: Window): string[] {
  return [...window.document.querySelectorAll("div, span, p")].map((element) => {
    const style = window.getComputedStyle(element);
    return [
      window.document.compatMode,
      style.getPropertyValue("margin-left"),
      style.getPropertyValue("margin-top"),
      style.getPropertyValue("padding-left"),
      style.getPropertyValue("color"),
      style.getPropertyValue("opacity"),
      style.getPropertyValue("margin-bottom"),
    ].join(" ");
  });
}

/** Reads every element, changes the document's mode with `step`, and reads again. */
function trace(Implementation: typeof JSDOM, markup: string, step: (window: Window) => void) {
  const { window } = new Implementation(markup);
  const before = read(window);
  step(window);
  const after = read(window);
  window.close();
  return { before, after };
}

describe("Author stylesheet cascade in quirks mode", () => {
  it("matches ids and classes without case only in documents without a doctype, as jsdom does", () => {
    // Given a sheet with upper-case class and id selectors over lower-case markup
    const cases: [string, (window: Window) => void][] = [
      // When the document has no doctype, then gains one
      [
        `<head>${sheet}</head><body>${body}</body>`,
        (window) => {
          const { document } = window;
          document.insertBefore(
            document.implementation.createDocumentType("html", "", ""),
            document.documentElement,
          );
        },
      ],
      // When the document has a doctype, then loses it
      [
        `<!doctype html><head>${sheet}</head><body>${body}</body>`,
        (window) => window.document.doctype?.remove(),
      ],
    ];
    for (const [markup, step] of cases) {
      // Then every computed value and mode matches jsdom's before and after the change
      const ours = trace(JSDOM, markup, step);
      expect(ours).toEqual(trace(reference.JSDOM, markup, step));
      expect(ours.before[0]).not.toEqual(ours.after[0]);
    }
  });

  it("keeps quirks and no-quirks documents of one Window apart, as jsdom does", () => {
    // Given one Window whose document is in no-quirks mode, and a quirks document it parses
    const run = (Implementation: typeof JSDOM) => {
      const { window } = new Implementation(
        `<!doctype html><head>${sheet}</head><body>${body}</body>`,
      );
      const first = read(window);
      // When a quirks document from DOMParser and a template's contents carry the same rules
      const parsed = new window.DOMParser().parseFromString(`${sheet}${body}`, "text/html");
      const template = window.document.createElement("template") as InstanceType<
        Window["HTMLTemplateElement"]
      >;
      template.innerHTML = sheet + body;
      window.document.body?.append(template);
      const content = [...template.content.querySelectorAll("div, span")].map((element) =>
        window.getComputedStyle(element).getPropertyValue("margin-left"),
      );
      const modes = [parsed.compatMode, template.content.ownerDocument?.compatMode];
      // Then the Window's own document reads the same as before
      const again = read(window);
      window.close();
      return { first, again, content, modes };
    };
    const ours = run(JSDOM);
    expect(ours).toEqual(run(reference.JSDOM));
    expect(ours.again).toEqual(ours.first);
  });
});
