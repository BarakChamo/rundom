// Pins that values served by the direct CSS tier compute exactly as the general substitution path computes them.
import { describe, expect, it } from "vitest";
import { JSDOM } from "@run-dom/jsdom";
import { createRequire } from "node:module";

const { JSDOM: ReferenceJSDOM }: { JSDOM: typeof JSDOM } = createRequire(import.meta.url)("jsdom");

const easings = [
  "ease",
  "linear",
  "ease-in",
  "ease-out",
  "ease-in-out",
  "EASE-IN",
  "cubic-bezier(0.4, 0, 0.2, 1)",
  "cubic-bezier(.4,0,.2,1)",
  "cubic-bezier(0.25, 0.1, 0.25, 1)",
  "cubic-bezier(0, 0, 1, 1)",
  "cubic-bezier(0.1234567, -2, 0.5, 3)",
  "ease, linear",
  "cubic-bezier(0.4, 0, 0.2, 1), ease-out",
  "step-start",
  "steps(4, end)",
  "linear(0, 1)",
  "inherit",
];

describe("direct CSS tier", () => {
  it("computes declared easing lists as the substitution path computes them", () => {
    // Given: each easing declared directly and through a custom property on twin elements
    const rules = easings
      .map(
        (easing, index) =>
          `#d${index}{transition-timing-function:${easing}}#v${index}{--e:${easing};transition-timing-function:var(--e)}`,
      )
      .join("");
    const markup = easings.map((_, index) => `<i id="d${index}"></i><i id="v${index}"></i>`);
    const { window } = new JSDOM(`<style>${rules}</style>${markup.join("")}`);
    try {
      for (const [index, easing] of easings.entries()) {
        // When: both computed values are read
        const read = (id: string) =>
          window
            .getComputedStyle(window.document.getElementById(id)!)
            .getPropertyValue("transition-timing-function");
        // Then: the direct declaration computes to the substituted value
        expect(read(`d${index}`), easing).toBe(read(`v${index}`));
      }
    } finally {
      window.close();
    }
  });

  it("computes texts that resolve without a frame as the substitution path and jsdom do", () => {
    // Given: declarations whose computed value the tier answers from their text, each declared
    // directly and through a custom property, plus near misses it must leave to the frame
    const shadows = [
      "0px 3px 1px -2px rgba(0,0,0,0.2),0px 2px 2px 0px rgba(0,0,0,0.14),0px 1px 5px 0px rgba(0,0,0,0.12)",
      "0 1px 2px rgba(0, 0, 0, 0.05)",
      "inset 0 0 0 1px rgb(0, 0, 0)",
      "0 0 1px rgba(0, 0, 0, 0)",
      "0 1px 2px 0.5px rgb(1, 2, 3)",
      "0 1em 2px rgb(0, 0, 0)",
      "0 1px 2px #ccc",
      "0 1px 2px currentcolor",
      "none",
    ];
    const declarations: (readonly [string, string, readonly string[]])[] = [
      ...["normal", "italic", "oblique"].map((v) => ["font-style", v, ["font-style"]] as const),
      ...["auto", "cover", "contain", "10px"].map(
        (v) => ["background-size", v, ["background-size"]] as const,
      ),
      ["background-image", "none", ["background-image"]],
      ["list-style-image", "none", ["list-style-image"]],
      ...["0% 0%", "50% 50%", "100% 0%", "left top", "10px 2em"].map(
        (v) =>
          ["background-position", v, ["background-position-x", "background-position-y"]] as const,
      ),
      ["background", "rgb(1, 2, 3)", ["background-size", "background-position-x"]],
      ...shadows.map(
        (v) =>
          [
            "box-shadow",
            v,
            [
              "box-shadow",
              "box-shadow-color",
              "box-shadow-offset",
              "box-shadow-blur",
              "box-shadow-spread",
              "box-shadow-position",
            ],
          ] as const,
      ),
    ];
    const rules = declarations
      .map(([name, value], i) => `#d${i}{${name}:${value}}#v${i}{--e:${value};${name}:var(--e)}`)
      .join("");
    const markup = `<style>${rules}</style>${declarations.map((_, i) => `<i id="d${i}"></i><i id="v${i}"></i>`).join("")}`;
    const ours = new JSDOM(markup).window;
    const theirs = new ReferenceJSDOM(markup).window;
    try {
      for (const [i, [name, value, reads]] of declarations.entries())
        for (const read of reads) {
          // When: the computed value is read directly, through var() and in jsdom 31.0.1
          const value_ = (window: typeof ours, id: string) =>
            window.getComputedStyle(window.document.getElementById(id)!).getPropertyValue(read);
          const direct = value_(ours, `d${i}`);
          // Then: all three agree
          expect(direct, `${name}: ${value} -> ${read}`).toBe(value_(ours, `v${i}`));
          expect(direct, `${name}: ${value} -> ${read} (jsdom)`).toBe(value_(theirs, `d${i}`));
        }
    } finally {
      ours.close();
      theirs.close();
    }
  });

  it("computes Material UI transitions and font declarations unchanged", () => {
    // Given: an Emotion-shaped rule with shorthands and values the tier serializes
    const { window } = new JSDOM(
      `<style>.c{font-family:"Roboto","Helvetica","Arial",sans-serif;font-size:0.875rem;letter-spacing:0.02857em;border-radius:4px 8px;transition:background-color 250ms cubic-bezier(0.4, 0, 0.2, 1) 0ms,box-shadow 250ms cubic-bezier(0.4,0,0.2,1) 0ms}.c:hover{line-height:1.75}</style><b class="c" id="x"></b>`,
    );
    try {
      // When: the computed values are read
      const style = window.getComputedStyle(window.document.getElementById("x")!);
      // Then: they equal jsdom 31.0.1's computed values
      expect([
        style.getPropertyValue("font-family"),
        style.getPropertyValue("font-size"),
        style.getPropertyValue("letter-spacing"),
        style.getPropertyValue("border-radius"),
        style.getPropertyValue("border-bottom-left-radius"),
        style.getPropertyValue("transition-timing-function"),
      ]).toEqual([
        "Roboto, Helvetica, Arial, sans-serif",
        "14px",
        "0.39998px",
        "4px 8px",
        "8px",
        "cubic-bezier(0.4, 0, 0.2, 1), cubic-bezier(0.4, 0, 0.2, 1)",
      ]);
      expect(window.document.styleSheets[0]!.cssRules[0]!.cssText).toBe(
        ".c { font-family: Roboto, Helvetica, Arial, sans-serif; font-size: 0.875rem; letter-spacing: 0.02857em; border-radius: 4px 8px; transition: background-color 250ms cubic-bezier(0.4, 0, 0.2, 1) 0ms, box-shadow 250ms cubic-bezier(0.4, 0, 0.2, 1) 0ms; }",
      );
    } finally {
      window.close();
    }
  });

  it("computes jsdom's user-agent display for form controls and marquee", () => {
    // Given: elements jsdom's default stylesheet makes inline-block, and neighbours it does not
    const { window } = new JSDOM(
      '<input id="a"><button id="b"></button><select id="c"></select><marquee id="d"></marquee><input type="checkbox" id="e"><textarea id="f"></textarea><input type="hidden" id="g"><span id="h"></span>',
    );
    try {
      // When: their computed display is read
      const displays = ["a", "b", "c", "d", "e", "f", "g", "h"].map(
        (id) => window.getComputedStyle(window.document.getElementById(id)!).display,
      );
      // Then: they match jsdom 31.0.1
      expect(displays).toEqual([
        "inline-block",
        "inline-block",
        "inline-block",
        "inline-block",
        "inline-block",
        "inline",
        "none",
        "inline",
      ]);
    } finally {
      window.close();
    }
  });
});
