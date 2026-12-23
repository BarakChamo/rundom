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

type Styled = InstanceType<InstanceType<typeof JSDOM>["window"]["HTMLElement"]>;

/** Applies `steps` to one element per engine, and returns what script and the cascade see after each. */
function replay(steps: readonly ((element: Styled) => void)[], reads: readonly string[]) {
  return [JSDOM, reference.JSDOM].map((Constructor) => {
    const { window } = new Constructor(
      '<head><base href="https://a.test/"></head><style>:root{--n:3px;--u:url(r.png)}</style><body>',
    );
    const seen: unknown[] = [];
    // Every outcome is worked out on its second appearance and remembered from the third.
    for (let round = 0; round < 3; round++) {
      const element = window.document.createElement("div") as Styled;
      window.document.body!.append(element);
      for (const step of steps) {
        step(element);
        const { style } = element;
        const computed = window.getComputedStyle(element);
        seen.push([
          element.getAttribute("style"),
          Array.from(style as Iterable<string>, (name) => [
            name,
            style.getPropertyValue(name),
            style.getPropertyPriority(name),
          ]),
          reads.map((name) => computed.getPropertyValue(name)),
        ]);
      }
    }
    window.close();
    return seen;
  });
}

describe("inline writes that need jsdom's own block", () => {
  it.each<[string, readonly [string, string, string?][], readonly string[]]>([
    ["a calculation on a border side", [["border-top", "calc(1px + 2px)"]], ["border-top-width"]],
    ["spacing inside env()", [["border-top", "env(x, 1px)"]], ["border-top-width"]],
    ["a negative border calculation", [["border", "calc(-5px)"]], ["border-top-width"]],
    ["an important background", [["background", "url(a.png)", "important"]], ["background-image"]],
    ["a unitless background position", [["background", "0"]], ["background-position"]],
    ["overflow axes", [["overflow-x", "hidden"], ["overflow-y", "auto"]], ["overflow"]], // prettier-ignore
    ["a pending shorthand and a part", [["margin-top", "1px"], ["margin", "var(--n)"], ["margin-top", "2px"]], ["margin-top", "margin-left"]], // prettier-ignore
    ["a shadow beside a pending shorthand", [["box-shadow", "0 1px 2px red"], ["size", "env(x, 1px)"]], ["box-shadow", "width"]], // prettier-ignore
    ["a display type its text shortens", [["display", "block math"]], ["display"]],
    ["a flow-relative reset", [["margin-left", "3px"], ["margin-inline-start", "inherit"]], ["margin-left"]], // prettier-ignore
    ["spacing around var()", [["--a", "0  calc(1px * var(--n)) , red"]], ["--a"]],
    ["a rejected write", [["font-size", "calc(1px + 2px)"], ["font-size", "2px 3px"]], ["font-size"]], // prettier-ignore
  ])("should match jsdom for %s", (_label, writes, reads) => {
    // Given: one element per engine
    // When: the writes are applied to a new element three times
    const [candidate, expected] = replay(
      writes.map(
        ([name, value, priority]) =>
          (element: Styled) =>
            element.style.setProperty(name, value, priority),
      ),
      reads,
    );
    // Then: text, longhands and computed values agree after each write
    expect(candidate).toEqual(expected);
  });

  it("should resolve each URL against the base it was written under", () => {
    // Given: writes and attribute texts holding URLs, directly and through a variable
    const rebase = (host: string) => (element: Styled) =>
      element.ownerDocument!.querySelector("base")!.setAttribute("href", `https://${host}.test/`);
    // When: the document's base changes between them, before anything reads the style
    const [candidate, expected] = replay(
      [
        rebase("b"),
        (element) => {
          element.setAttribute("style", "background-image: url(a.png); --x: var(--u)");
          rebase("c")(element);
        },
        (element) => element.style.setProperty("list-style-image", "url(l.png)"),
        (element) => {
          element.style.cssText = "background-image: var(--u); border-image-source: url(b.png)";
          rebase("d")(element);
        },
      ],
      ["background-image", "list-style-image", "border-image-source"],
    );
    // Then: computed URLs agree
    expect(candidate).toEqual(expected);
  });

  it("should read current computed styles after inline writes elsewhere and on the element", () => {
    // Given: a sheet, two unrelated elements, and a computed style read from one
    const { window } = new JSDOM("<style>p{color:rgb(1, 2, 3)}</style><p></p><i></i>");
    const [paragraph, other] = [...window.document.body!.children] as Styled[];
    const computed = window.getComputedStyle(paragraph!);
    expect(computed.color).toBe("rgb(1, 2, 3)");
    // When: the other element's style changes, then the paragraph's own
    other!.style.setProperty("width", "var(--x)");
    const unrelated = computed.color;
    paragraph!.style.setProperty("color", "blue");
    // Then: each read is current
    expect([unrelated, computed.color]).toEqual(["rgb(1, 2, 3)", "rgb(0, 0, 255)"]);
    window.close();
  });
});
