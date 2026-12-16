// Pins that every legacy property alias jsdom 31.0.1 maps writes and reads its target, in declarations and computed styles.
import { describe, expect, it } from "vitest";
import { JSDOM } from "@run-dom/jsdom";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { JSDOM: ReferenceJSDOM }: { JSDOM: typeof JSDOM } = require("jsdom");
const {
  aliases,
}: {
  aliases: ReadonlyMap<string, string>;
} = require("jsdom/lib/jsdom/living/css/properties/compatibility.js");

/** One non-initial value per alias target. */
const values: Record<string, string> = {
  "column-gap": "3px",
  gap: "3px",
  "row-gap": "3px",
  "font-width": "condensed",
  "overflow-wrap": "break-word",
  "align-content": "center",
  "align-items": "center",
  "align-self": "center",
  animation: "x 2s",
  "animation-delay": "2s",
  "animation-direction": "reverse",
  "animation-duration": "2s",
  "animation-fill-mode": "both",
  "animation-iteration-count": "2",
  "animation-name": "x",
  "animation-play-state": "paused",
  "animation-timing-function": "linear",
  appearance: "none",
  "backface-visibility": "hidden",
  "background-clip": "content-box",
  "background-origin": "content-box",
  "background-size": "3px 4px",
  "border-bottom-left-radius": "3px",
  "border-bottom-right-radius": "3px",
  "border-radius": "3px",
  "border-top-left-radius": "3px",
  "border-top-right-radius": "3px",
  "box-shadow": "red 1px 1px",
  "box-sizing": "border-box",
  filter: "blur(1px)",
  flex: "2",
  "flex-basis": "3px",
  "flex-direction": "column",
  "flex-flow": "column wrap",
  "flex-grow": "2",
  "flex-shrink": "2",
  "flex-wrap": "wrap",
  "justify-content": "center",
  mask: "none",
  "mask-border": "none",
  "mask-border-outset": "1",
  "mask-border-repeat": "round",
  "mask-border-slice": "1",
  "mask-border-source": "none",
  "mask-border-width": "1",
  "mask-clip": "content-box",
  "mask-composite": "add",
  "mask-image": "none",
  "mask-origin": "content-box",
  "mask-position": "1px 2px",
  "mask-repeat": "no-repeat",
  "mask-size": "3px",
  order: "2",
  perspective: "3px",
  "perspective-origin": "1px 2px",
  transform: "scale(2)",
  "transform-origin": "1px 2px",
  "transform-style": "preserve-3d",
  transition: "opacity 2s",
  "transition-delay": "2s",
  "transition-duration": "2s",
  "transition-property": "opacity",
  "transition-timing-function": "linear",
  "user-select": "none",
  "text-size-adjust": "none",
};
const camelName = (name: string) =>
  name
    .replace(/^-webkit-/, "webkit-")
    .replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase());
const origins = ["rule", "attribute", "setProperty", "camel-case property"] as const;

function read(
  Implementation: typeof JSDOM,
  origin: (typeof origins)[number],
  alias: string,
  target: string,
  value: string,
): string {
  const text = `${alias}: ${value}`;
  const html =
    origin === "rule"
      ? `<style>#t { ${text} }</style><div id=t></div>`
      : origin === "attribute"
        ? `<div id=t style="${text}"></div>`
        : "<div id=t></div>";
  const { window } = new Implementation(html);
  try {
    const element = window.document.getElementById("t");
    if (!element) throw new Error("Expected the fixture's target");
    if (origin === "setProperty") element.style.setProperty(alias, value);
    if (origin === "camel-case property") Reflect.set(element.style, camelName(alias), value);
    const sheet = window.document.styleSheets[0]?.cssRules[0];
    const style = origin === "rule" && sheet && "style" in sheet ? sheet.style : element.style;
    if (!(style instanceof window.CSSStyleDeclaration)) throw new Error("Expected a declaration");
    const computed = window.getComputedStyle(element);
    return JSON.stringify([
      computed.getPropertyValue(target),
      computed.getPropertyValue(alias),
      style.getPropertyValue(alias),
      style.getPropertyValue(target),
      String(Reflect.get(style, camelName(alias))),
      style.cssText,
      Array.from({ length: style.length }, (_, index) => style.item(index)).join(","),
    ]);
  } finally {
    window.close();
  }
}

describe("CSSStyleDeclaration legacy aliases", () => {
  for (const origin of origins)
    it(`should store and compute every alias written by ${origin} as jsdom does`, () => {
      const differing: string[] = [];
      for (const [alias, target] of aliases) {
        // Given: an alias and a value its target accepts
        const value = values[target];
        if (value === undefined) throw new Error(`Expected a value for ${target}`);
        // When: the alias is written and both names are read back
        const ours = read(JSDOM, origin, alias, target, value);
        const theirs = read(ReferenceJSDOM, origin, alias, target, value);
        // Then: the declaration and the computed style match jsdom under both names
        if (ours !== theirs) differing.push(`${alias}: ${ours} jsdom ${theirs}`);
      }
      expect(differing).toEqual([]);
    });
});
