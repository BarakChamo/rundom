// Pins that single computed-property reads, which skip the element's full cascade, equal jsdom's for random sheets, inline styles and edits.
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { JSDOM } from "@run-dom/jsdom";

const require = createRequire(import.meta.url);
const reference: { JSDOM: typeof JSDOM } = require("jsdom");

type Window = JSDOM["window"];

const properties =
  "animation-name backdrop-filter clear clip-path contain container-type content-visibility direction display filter float height isolation margin-bottom margin-left margin-right margin-top mix-blend-mode object-fit opacity overflow overflow-x overflow-y perspective pointer-events position rotate scale scrollbar-gutter transform transition-delay transition-duration translate visibility width will-change z-index".split(
    " ",
  );
const declarations =
  "display:none;display:flex;display:inline-flex;display:contents;display:inline;display:var(--d);display:inherit;visibility:hidden;visibility:inherit;visibility:revert;position:absolute;position:relative;pointer-events:none;overflow:hidden;overflow:auto scroll;overflow-x:scroll;overflow-inline:hidden;direction:rtl;opacity:0;opacity:.5;transform:translate(1px);translate:1px;filter:blur(2px);margin:1em 2px;margin-inline-start:4px;margin-left:auto;width:10px;inline-size:7px;height:50%;z-index:3;float:left;transition:opacity .2s;animation:x 1s;container:a / size;will-change:transform;contain:paint;all:unset;all:revert;writing-mode:vertical-rl;--d:flex;color:red".split(
    ";",
  );
const selectors =
  "*;.a;.b;#i1;div;span;button;input;.a .b;.a > *;.b + *;:first-child;:not(.a);div.a:hover;:root;body;[dir=rtl];.a, #i2;.b::before".split(
    ";",
  );
const tags = "div span p button input ul li a table h1 iframe dialog".split(" ");

function generator(seed: number) {
  let state = seed;
  const next = (limit: number) => {
    state = (state * 1103515245 + 12345) % 2 ** 31;
    return Math.floor((state / 2 ** 31) * limit);
  };
  const pick = (values: readonly string[]) => values[next(values.length)] ?? "";
  const block = () =>
    Array.from({ length: 1 + next(3) }, () => pick(declarations) + (next(9) ? "" : " !important"));
  const rule = (): string => {
    const text = `${pick(selectors)}{${block().join(";")}}`;
    const kind = next(24);
    if (kind === 0) return `@media ${pick(["(min-width:1px)", "print"])}{${text}}`;
    if (kind === 1) return `@supports (display:grid){${text}}`;
    if (kind === 2) return `@layer x{${text}}`;
    return text;
  };
  const element = (depth: number): string => {
    const tag = pick(tags);
    const attributes = [
      `class="${pick(["a", "b", "a b", "c"])}"`,
      next(4) ? "" : `id=i${next(3)}`,
      next(3) ? "" : `style="${block().join(";")}"`,
      next(12) ? "" : "dir=rtl",
      next(12) ? "" : "hidden",
      tag === "iframe" ? "width=50" : "",
    ];
    const children = depth < 3 ? Array.from({ length: next(4) }, () => element(depth + 1)) : ["x"];
    return `<${tag} ${attributes.join(" ")}>${children.join("")}</${tag}>`;
  };
  return { next, pick, block, rule, element };
}

function read(window: Window): string[] {
  return [...window.document.querySelectorAll("html, body, body *")].flatMap((element, index) =>
    // A different property comes first each time, so no read leans on an earlier full cascade.
    properties.map((_, offset) => {
      const property = properties[(index + offset) % properties.length] ?? "";
      return `${element.tagName}#${index} ${property}: ${window.getComputedStyle(element).getPropertyValue(property)}`;
    }),
  );
}

describe("single computed property reads", () => {
  for (const seed of [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12])
    it(`equal jsdom before and after edits for random document ${seed}`, () => {
      // Given: the same random sheets and tree in both engines, in quirks mode for one seed in four
      const { next, pick, block, rule, element } = generator(seed);
      const sheets = Array.from({ length: 2 }, () =>
        Array.from({ length: next(6) }, rule).join("\n"),
      );
      const markup =
        (seed % 4 ? "<!doctype html>" : "") +
        sheets.map((text) => `<style>${text}</style>`).join("") +
        `<body>${element(0)}${element(0)}`;
      const windows = [new JSDOM(markup).window, new reference.JSDOM(markup).window] as const;
      expect(read(windows[0])).toEqual(read(windows[1]));
      // When: an inline style, a class, a rule and a rule's declaration change in turn
      const position = next(8);
      const text = block().join(";");
      const inserted = rule();
      const name = pick(["a", "b"]);
      const edits: ((window: Window) => void)[] = [
        ({ document }) =>
          document.body!.querySelectorAll("*")[position]?.setAttribute("style", text),
        ({ document }) => void (document.body!.firstElementChild!.className = name),
        ({ document }) => void document.styleSheets[0]!.insertRule(inserted, 0),
        ({ document }) =>
          document.styleSheets[0]!.insertRule("div{position:fixed}", 0) && undefined,
        ({ document }) => {
          const [first] = document.styleSheets[0]!.cssRules;
          if (first && "style" in first) Reflect.set(Object(first.style), "position", "sticky");
        },
        ({ document }) => void (document.styleSheets[0]!.disabled = true),
      ];
      for (const edit of edits) {
        edit(windows[0]);
        edit(windows[1]);
        // Then: every property still equals jsdom's
        expect(read(windows[0])).toEqual(read(windows[1]));
      }
      for (const window of windows) window.close();
    });

  it("keep a live declaration current and convert the property name once", () => {
    for (const { JSDOM: Implementation } of [{ JSDOM }, reference]) {
      // Given: a retained computed declaration
      const { window } = new Implementation("<p><b>x</b></p>");
      const child = window.document.querySelector("b")!;
      const style = window.getComputedStyle(child);
      expect(style.getPropertyValue("visibility")).toBe("visible");
      // When: an ancestor's style changes and the name is an object
      window.document.querySelector("p")!.setAttribute("style", "visibility: hidden");
      let conversions = 0;
      const name = { toString: () => (conversions++, "VISIBILITY") };
      // Then: the read is current, and detaching the element empties it
      expect(Reflect.apply(style.getPropertyValue, style, [name])).toBe("hidden");
      expect(conversions).toBe(1);
      child.remove();
      expect(style.getPropertyValue("visibility")).toBe("");
    }
  });
});
