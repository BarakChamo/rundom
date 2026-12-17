// Pins jsdom's results for the CSS paths that skip the reference engine on a test file's first reads:
// frame-free contextual longhands, lazy keyframe declarations and direct inline block serialization.
import { describe, expect, it } from "vitest";
import { JSDOM } from "@run-dom/jsdom";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { JSDOM: ReferenceJSDOM }: { JSDOM: typeof JSDOM } = require("jsdom");
type KeyframesRule = InstanceType<JSDOM["window"]["CSSKeyframesRule"]>;
type KeyframeRule = InstanceType<JSDOM["window"]["CSSKeyframeRule"]>;

/** Runs one probe under both providers and lists the keys whose results differ. */
function differences(probe: (Provider: typeof JSDOM) => Record<string, unknown>): string[] {
  const ours = probe(JSDOM);
  const theirs = probe(ReferenceJSDOM);
  return Object.keys(theirs)
    .filter((key) => JSON.stringify(ours[key]) !== JSON.stringify(theirs[key]))
    .map((key) => `${key}: ${JSON.stringify(ours[key])} jsdom ${JSON.stringify(theirs[key])}`);
}

const parentValues: Record<string, string> = {
  "box-shadow": "1px 2px 3px currentcolor",
  "box-shadow-color": "currentcolor",
  "column-rule-color": "currentcolor",
  "row-rule-color": "currentcolor",
  "column-rule-style": "solid",
  "column-rule-width": "3px",
  "row-rule-width": "thick",
  "font-style": "italic",
  "transition-timing-function": "linear",
  translate: "10px",
  "border-spacing": "3px",
  "aspect-ratio": "2",
  "counter-reset": "a 2",
  "background-size": "cover",
  "transform-origin": "10px 20px",
  "background-position-x": "10px",
};

describe("CSS first-use paths", () => {
  it("computes CSS-wide keywords on contextual longhands as jsdom does", () => {
    // Given: each contextual longhand declared on a parent with a currentcolor-bearing value where
    // it takes one, and a CSS-wide keyword on the child, in a rule and inline
    const differing = differences((Provider) => {
      let css = "";
      let html = "";
      const cases: [string, string, string][] = [];
      for (const [name, parent] of Object.entries(parentValues))
        for (const keyword of ["inherit", "initial", "unset", "INHERIT"]) {
          const id = `k${cases.length}`;
          cases.push([id, name, keyword]);
          css += `#p${id}{color:blue;${name}:${parent}}#r${id}{color:red;${name}:${keyword}}`;
          html += `<div id="p${id}"><i id="r${id}"></i></div>`;
          html += `<div style="color:blue;${name}:${parent}"><b id="s${id}" style="color:red;${name}:${keyword}"></b></div>`;
        }
      const { window } = new Provider(`<style>${css}</style>${html}`);
      // When: each child's keyword longhand is read
      return Object.fromEntries(
        cases.flatMap(([id, name, keyword]) =>
          ["r", "s"].map((kind) => [
            `${kind} ${name}: ${keyword}`,
            window
              .getComputedStyle(window.document.getElementById(`${kind}${id}`)!)
              .getPropertyValue(name),
          ]),
        ),
      );
    });
    // Then: every value is jsdom's
    expect(differing).toEqual([]);
  });

  it("computes easing lists beside var() colors as jsdom does", () => {
    // Given: Material UI's transition longhands next to var() colors, in a rule and inline
    const easings = [
      "cubic-bezier(0.4, 0, 0.2, 1)",
      "cubic-bezier(0.4,0,0.2,1),cubic-bezier(0.4, 0, 0.6, 1)",
      "ease, linear",
      "EASE-IN-OUT",
      "steps(4, jump-end)",
      "linear(0, 0.25 75%, 1)",
      "cubic-bezier(0.4, 0, 0.2, 1.50)",
    ];
    const differing = differences((Provider) => {
      const css = easings
        .map(
          (easing, index) =>
            `.e${index}{--c:rgb(1, 2, 3);transition-timing-function:${easing};color:var(--c);border-color:var(--c)}`,
        )
        .join("");
      const html = easings
        .map(
          (easing, index) =>
            `<p class="e${index}"><i id="r${index}"></i></p><p style="--c:red;transition-timing-function:${easing};color:var(--c)" id="s${index}"></p>`,
        )
        .join("");
      const { window } = new Provider(`<style>${css}</style>${html}`);
      // When: the easing, its color neighbours and an inheriting child are read
      const out: Record<string, string> = {};
      easings.forEach((easing, index) => {
        for (const id of [`s${index}`, `r${index}`]) {
          const element = window.document.getElementById(id)!;
          const target = id.startsWith("r") ? element.parentElement! : element;
          const style = window.getComputedStyle(target);
          for (const name of ["transition-timing-function", "color", "border-top-color"])
            out[`${id} ${easing} ${name}`] = style.getPropertyValue(name);
          out[`${id} child color`] = window.getComputedStyle(element).color;
        }
      });
      return out;
    });
    // Then: every value is jsdom's
    expect(differing).toEqual([]);
  });

  it("computes custom properties beside frame-free contextual longhands as jsdom does", () => {
    // Given: custom properties of several shapes on elements whose only contextual longhand needs
    // no frame of its own (env() is left out: RunDOM keeps its text with or without a frame)
    const values = ["rgb(1,2,3)", "#1976D2", "calc(2px*2)", "calc(var(--b) * 2)", "var(--b)"];
    values.push("var(--b,1px)", " 2px ", "a  b", "var(--b)  var(--b)", "calc(var(--b)*2)");
    values.push("attr(data-x)", "url(a.png)", "0 1px 2px rgba(0,0,0,.2)");
    values.push("calc( 1px + 2px )", "url( a.png )", "a\\62 c", "\\31 px", "f( a , b )");
    values.push("linear-gradient(red,blue)", "hsl(0 0% 0%/.5)", "x var(--b) y", "[ a ]");
    const neighbours = ["transition-timing-function:ease", "font-style:inherit", "zoom:initial"];
    const differing = differences((Provider) => {
      let css = "";
      let html = "";
      values.forEach((value, index) =>
        neighbours.forEach((neighbour, at) => {
          css += `.v${index}n${at}{--b:2px;--x:${value};${neighbour}}`;
          html += `<div class="v${index}n${at}" id="v${index}n${at}"><i></i></div>`;
        }),
      );
      const { window } = new Provider(`<style>${css}</style>${html}`);
      // When: the custom property is read on the element and its child
      const out: Record<string, string> = {};
      values.forEach((value, index) =>
        neighbours.forEach((neighbour, at) => {
          const element = window.document.getElementById(`v${index}n${at}`)!;
          for (const [kind, target] of [
            ["element", element],
            ["child", element.firstElementChild!],
          ] as const)
            out[`${kind} ${neighbour} --x: ${value}`] = window
              .getComputedStyle(target)
              .getPropertyValue("--x");
        }),
      );
      return out;
    });
    // Then: every value is jsdom's
    expect(differing).toEqual([]);
  });

  it("computes contextual longhands whose computed text differs from their own beside var() colors", () => {
    // Given: contextual longhands with texts that normalize, each next to a var() color, in a rule
    // with an inheriting child and inline
    const cases: Record<string, string[]> = {
      "aspect-ratio": ["4/3", "auto 2", "2"],
      "font-style": ["oblique 10deg", "OBLIQUE", "italic", "oblique 14deg"],
      "border-spacing": ["1px  2px", "3px 3px", "1em"],
      "transition-timing-function": ["EASE", "ease", "ease ,linear", "steps(2)", "step-start"],
      "counter-reset": ["a", "a 0", "none"],
      "grid-auto-flow": ["row dense", "dense row", "column"],
      "background-size": ["10px auto", "auto auto", "auto", "50%"],
      "object-position": ["left", "center", "50% 50%"],
      "transform-origin": ["left top", "center", "50% 50% 0px", "1em 2em"],
      scale: ["1 1", "2", "1 1 1"],
      rotate: ["x 10deg", "0deg", "1turn"],
      zoom: ["150%", "1", "normal"],
      "box-shadow": ["red 1px 1px", "none", "1px 1px 0 0 red"],
      "column-rule-width": ["thin", "medium", "1em"],
      "column-rule-style": ["SOLID", "none"],
      translate: ["10px 0", "0px", "1em 0 0"],
      "background-position-x": ["left", "right 10px", "center"],
      "offset-rotate": ["auto 0deg", "reverse", "45deg auto"],
      "list-style-image": ["none", "NONE"],
      "overflow-clip-margin": ["content-box 0px", "0px", "1em"],
      "perspective-origin": ["left", "center center"],
      "counter-increment": ["a 1", "a"],
      "grid-auto-rows": ["auto", "minmax(auto, auto)", "1em"],
    };
    const entries = Object.entries(cases).flatMap(([name, values]) =>
      values.map((value) => [name, value] as const),
    );
    const differing = differences((Provider) => {
      const declarations = (name: string, value: string, color: string) =>
        `--c:${color};color:var(--c);font-size:20px;${name}:${value}`;
      const css = entries
        .map(([name, value], index) => `#x${index}{${declarations(name, value, "rgb(1, 2, 3)")}}`)
        .join("");
      const html = entries
        .map(
          ([name, value], index) =>
            `<div id="x${index}"><i></i></div><p id="i${index}" style="${declarations(name, value, "red")}"></p>`,
        )
        .join("");
      const { window } = new Provider(`<style>${css}</style>${html}`);
      // When: the longhand is read on the rule's element, its child and the inline element
      const out: Record<string, string> = {};
      entries.forEach(([name, value], index) => {
        const element = window.document.getElementById(`x${index}`)!;
        const inline = window.document.getElementById(`i${index}`)!;
        for (const [kind, target] of [
          ["rule", element],
          ["child", element.firstElementChild!],
          ["inline", inline],
        ] as const)
          out[`${kind} ${name}: ${value}`] = window.getComputedStyle(target).getPropertyValue(name);
      });
      return out;
    });
    // Then: every value is jsdom's
    expect(differing).toEqual([]);
  });

  it("serves keyframe declarations built on first access as jsdom does", () => {
    // Given: keyframes with var(), shorthands, url() and an important declaration jsdom drops
    const differing = differences((Provider) => {
      const { window } = new Provider(
        "<style>@keyframes a{from{transform:var(--y) translateX(var(--x));opacity:1}50%{transform:scale(.8);color:red;background:url(x.png)}to{transform:scale(1) !important;opacity:0}}</style>",
      );
      const sheet = window.document.styleSheets[0]!;
      const rule = sheet.cssRules[0] as KeyframesRule;
      // When: each keyframe's declaration is read, written and the list extended
      const out: Record<string, unknown> = { rules: rule.cssRules.length };
      for (const [index, frame] of [...rule.cssRules].entries()) {
        const keyframe = frame as KeyframeRule;
        out[`${index} key`] = keyframe.keyText;
        out[`${index} text`] = keyframe.style.cssText;
        out[`${index} length`] = keyframe.style.length;
        out[`${index} transform`] = keyframe.style.getPropertyValue("transform");
        out[`${index} parent`] = keyframe.style.parentRule === keyframe;
        out[`${index} frame text`] = keyframe.cssText;
      }
      const first = rule.cssRules[0] as KeyframeRule;
      first.style.setProperty("opacity", "0.5");
      out["written"] = first.style.cssText;
      out["same style"] = first.style === (rule.cssRules[0] as KeyframeRule).style;
      rule.appendRule("80% { opacity: 0.5 }");
      out["found"] = (rule.findRule("80%") as KeyframeRule | null)?.style.cssText;
      return out;
    });
    // Then: every result is jsdom's
    expect(differing).toEqual([]);
  });

  it("serializes inline style blocks as jsdom does", () => {
    // Given: inline write sequences component libraries make; outline shorthands are left out, as
    // RunDOM's outline serialization differs from jsdom independently of this path
    const cases: [string, string, string?][][] = [
      [["overflow", "hidden"]],
      [
        ["padding-right", "17px"],
        ["overflow", "hidden"],
      ],
      [
        ["overflow-x", "hidden"],
        ["overflow-y", "auto"],
      ],
      [
        ["overflow-x", "hidden"],
        ["color", "red"],
        ["overflow-y", "hidden"],
      ],
      [
        ["overflow-x", "hidden", "important"],
        ["overflow-y", "hidden"],
      ],
      [
        ["overflow", "hidden", "important"],
        ["color", "red"],
      ],
      [
        ["overflow-x", "clip"],
        ["overflow-y", "visible"],
      ],
      [
        ["opacity", "0"],
        ["transition", "opacity 150ms cubic-bezier(0.4, 0, 0.2, 1) 0ms"],
      ],
      [
        ["transition", "opacity 225ms cubic-bezier(0.4, 0, 0.2, 1) 0ms, transform 150ms ease"],
        ["visibility", "hidden"],
      ],
      [
        ["transition-property", "opacity"],
        ["transition-duration", "1s"],
        ["transition-timing-function", "ease"],
        ["transition-delay", "0s"],
        ["transition-behavior", "normal"],
      ],
      [
        ["width", "10px"],
        ["height", "12px"],
        ["top", "-1px"],
        ["left", "-2px"],
      ],
      [
        ["border", "0"],
        ["position", "absolute"],
        ["width", "1px"],
      ],
      [
        ["inset", "0"],
        ["gap", "4px"],
      ],
      [
        ["top", "0"],
        ["right", "0"],
        ["bottom", "0"],
        ["left", "0"],
      ],
      [
        ["margin", "0 auto"],
        ["padding", "1px 2px"],
      ],
      [["flex", "1 1 0%"]],
      [
        ["text-decoration", "none"],
        ["list-style", "none"],
      ],
      [
        ["background-position", "10px 20px"],
        ["background-repeat", "no-repeat"],
      ],
      [
        ["border-radius", "4px"],
        ["transition-duration", "1s"],
      ],
      [["place-items", "center"]],
      [
        ["--x", "a"],
        ["overflow", "scroll"],
      ],
    ];
    const differing = differences((Provider) => {
      const { window } = new Provider("<div></div>");
      const out: Record<string, unknown> = {};
      // When: each step is written, then the block round-trips through the attribute and cssText
      cases.forEach((steps, index) => {
        const element = window.document.createElement("div");
        steps.forEach(([name, value, priority = ""], step) => {
          element.style.setProperty(name, value, priority);
          out[`${index}.${step} attribute`] = element.getAttribute("style");
          out[`${index}.${step} text`] = element.style.cssText;
        });
        element.setAttribute("style", element.style.cssText);
        out[`${index} reparsed`] = element.style.cssText;
        element.style.cssText = steps
          .map(([name, value, priority]) => `${name}: ${value}${priority ? " !important" : ""}`)
          .join("; ");
        out[`${index} assigned`] = [element.style.cssText, ...element.style];
      });
      return out;
    });
    // Then: every serialization is jsdom's
    expect(differing).toEqual([]);
  });
});
