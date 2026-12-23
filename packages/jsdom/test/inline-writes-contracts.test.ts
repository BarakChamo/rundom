// Replays random inline style writes and reads on RunDOM and jsdom, whose results must agree after every step.
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { JSDOM } from "@run-dom/jsdom";

const require = createRequire(import.meta.url);
const reference: { JSDOM: typeof JSDOM } = require("jsdom");

// Spellings RunDOM stores without the CSS parser, mixed with ones that need it or are invalid.
const lengths = ["0", "0px", "1px", "2.5em", "10%", "-0px", "1.0px"];
const offsets = [...lengths, "auto", "-3px"];
const colors = ["red", "RED", "rgb(1, 2, 3)", "rgb(1,2,3)", "rgb(300, 0, 0)", "#fff", "#A1b2C3"];
const sided = (name: string, options: readonly string[]) =>
  ["top", "right", "bottom", "left"].map((side) => [name + side, options] as const);
const values: Record<string, readonly string[]> = {
  ...Object.fromEntries([
    ...sided("", offsets),
    ...sided("margin-", offsets),
    ...sided("padding-", lengths),
  ]),
  margin: ["0", "0 auto", "auto auto", "1px 1px", "1px 2px 1px", "1px 2px 3px", "1px 2px 3px 4px"],
  padding: ["0px", "1px 2px 3px", "1px 1px 1px 1px", "4px 2px 4px 3px", "4px 2px 4px 2px", "-1px"],
  border: [
    "1px solid red",
    "1px solid #ccc",
    "0 dashed blue",
    "2px double transparent",
    "solid 1px red",
    "none",
  ],
  "border-top-width": ["3px", "thin"],
  background: [...colors, "none", "transparent", "red url(a.png)"],
  "background-color": [...colors, "transparent"],
  color: [...colors, "transparent"],
  opacity: ["0", "1", "0.5", ".5", "0.50", "1.5", "50%"],
  "z-index": ["1", "-1", "auto", "-0", "1.5", "007"],
  font: ["12px serif", "bold 1.5em Arial", "0 monospace", "12px Initial", "12px/1.5 Arial"],
  "font-size": lengths,
  "font-weight": ["bold", "400", "450", "bolder"],
  "text-align": ["left", "center", "CENTER", "start"],
  cursor: ["pointer"],
  "pointer-events": ["none"],
  "box-sizing": ["border-box"],
  display: ["none", "block", "table", "bogus"],
  transform: [
    "none",
    "translate(1px, -2px)",
    "translateY(5%)",
    "scale(1.5)",
    "rotate(45deg)",
    "rotate(0deg)",
    "translate(1px,2px)",
  ],
  transition: [
    "opacity 0.3s",
    "opacity 200ms ease-in",
    "color 0s",
    "opacity 0.3s ease",
    "all 1s",
    "color 1s linear, width 0.5s",
    "none",
  ],
  "--gap": ["4px", "1.50PX", "Auto", "#FFF", "initial", "a b"],
  "--Gap": ["x"],
  width: [...lengths, "auto"],
};
const names = Object.keys(values);

function randomFrom(seed: number) {
  let state = seed;
  return (count: number) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fffffff;
    return (state >>> 8) % count;
  };
}

describe("inline style writes", () => {
  it.each([1, 2, 3, 4, 5, 6])(
    "should store what jsdom stores for random writes, seed %i",
    (seed) => {
      // Given
      const documents = [JSDOM, reference.JSDOM].map((DOM) => new DOM("").window.document);
      const random = randomFrom(seed);
      const pick = <T>(list: readonly T[]) => list[random(list.length)] as T;

      for (let sample = 0; sample < 250; sample++) {
        const elements = documents.map((document) => {
          const element = document.createElement("div");
          return { element, style: element.style };
        });
        const subset = Array.from({ length: 1 + random(6) }, () => pick(names));
        const log: string[] = [];
        for (let step = 0; step < 12; step++) {
          // When
          const name = pick(subset);
          const value = pick(values[name] ?? []);
          const action = pick(["set", "set", "set", "set", "remove", "text", "read", "list"]);
          log.push(`${action} ${name}: ${value}`);
          const seen = elements.map(({ element, style }) => {
            let result: unknown;
            if (action === "set") style.setProperty(name, value);
            else if (action === "remove") result = style.removeProperty(name);
            else if (action === "text") style.cssText = `${name}: ${value}; color: red`;
            else if (action === "read")
              result = [style.getPropertyValue(name), style.getPropertyPriority(name)];
            else result = Array.from({ length: style.length }, (_, index) => style.item(index));
            return { result, text: style.cssText, attribute: element.getAttribute("style") };
          });

          // Then
          expect(seen[0], log.join("\n")).toEqual(seen[1]);
        }
        const all = elements.map(({ style }) => names.map((name) => style.getPropertyValue(name)));
        expect(all[0], log.join("\n")).toEqual(all[1]);
      }
    },
  );
});
