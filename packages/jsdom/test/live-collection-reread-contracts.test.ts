// Runs the same random edits on RunDOM and the installed jsdom while live collections are re-read, so a list remembered for repeated indexed reads never answers stale.
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { JSDOM } from "@run-dom/jsdom";

const require = createRequire(import.meta.url);
const reference: { JSDOM: typeof JSDOM } = require("jsdom");

type Window = JSDOM["window"];
type Element = InstanceType<Window["Element"]>;

const fixture = `<!doctype html><body data-k=body>
<ul id=u data-k=u><li data-k=l1 class=a>one</li><li data-k=l2 class="a b" name=n></li><li data-k=l3>three</li></ul>
<div data-k=d><p data-k=p1 class=b>text</p><p data-k=p2 name=n><span data-k=s1 class=a></span></p></div>
</body>`;

const classValues = ["a", "b", "a b", "", "A"];

/** A seeded generator, so both implementations take the same random path. */
function random(seed: number): (limit: number) => number {
  // mulberry32: unlike a plain LCG, its low bits do not cycle with a short period.
  let state = seed >>> 0;
  return (limit) => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) % limit;
  };
}

/** Reads every member through indexed access, as a render loop does, and names each by its key. */
function readIndexed(list: { length: number; [index: number]: Element | undefined }): string[] {
  const keys: string[] = [];
  for (let index = 0; index < list.length; index++)
    keys.push(list[index]?.getAttribute("data-k") ?? "missing");
  return keys;
}

/** Runs one seeded path on a window and returns every read it made, in order. */
function trace(window: Window, seed: number, steps: number): string[][] {
  const document = window.document;
  const next = random(seed);
  const list = document.getElementById("u");
  const body = document.body;
  if (!list || !body) throw new Error("Expected the fixture body and list");
  const collections = [
    body.children,
    list.children,
    document.getElementsByClassName("a"),
    document.getElementsByClassName("a b"),
    document.getElementsByTagName("li"),
    document.getElementsByName("n"),
  ];
  const reads: string[][] = [];
  let created = 0;
  for (let step = 0; step < steps; step++) {
    // Read one collection right before the edit and again right after it.
    const held = collections[next(collections.length)];
    if (!held) throw new Error("Expected a collection");
    reads.push(readIndexed(held));
    const elements = Array.from(body.querySelectorAll("*"));
    const target = elements[next(elements.length)];
    if (!target) throw new Error("Expected an element");
    switch (next(6)) {
      case 0:
        target.setAttribute("class", classValues[next(classValues.length)] ?? "");
        break;
      case 1:
        if (next(2)) target.setAttribute("name", "n");
        else target.removeAttribute("name");
        break;
      case 2:
        target.setAttribute("data-x", String(step));
        break;
      case 3: {
        const item = document.createElement(next(2) ? "li" : "p");
        item.setAttribute("data-k", `new${created++}`);
        item.className = classValues[next(classValues.length)] ?? "";
        (next(2) ? list : target).append(item);
        break;
      }
      case 4:
        if (target !== list) target.remove();
        break;
      default:
        target.textContent = `text${step}`;
    }
    reads.push(readIndexed(held));
    for (const collection of collections) reads.push(readIndexed(collection));
  }
  return reads;
}

describe("live collection re-reads under random edits", () => {
  it.each([1, 2, 3, 4])("should match jsdom for seed %i over 300 edits", (seed) => {
    // Given: the same fixture in RunDOM and jsdom, with live collections held.
    // When: one collection is read just before and just after each random edit.
    // Then: every indexed read names the same members in the same order.
    const actual = trace(new JSDOM(fixture).window, seed, 300);
    const expected = trace(new reference.JSDOM(fixture).window, seed, 300);
    expect(actual).toEqual(expected);
  });
});
