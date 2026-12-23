// Moves many live ranges through random edits on RunDOM and jsdom, and checks that unrelated edits stay cheap.
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { JSDOM } from "@run-dom/jsdom";
import { expectLinear } from "./scaling.js";

const require = createRequire(import.meta.url);
const reference: { JSDOM: typeof JSDOM } = require("jsdom");
type Document = JSDOM["window"]["document"];
type Node = Parameters<Document["importNode"]>[0];

const markup = "<main><p>one<b>two</b></p><p>three</p><div><i>four</i><i></i>five</div></main>";

/** Applies the same seeded edits to one document and records where its ranges end up. */
function replay(window: JSDOM["window"], seed: number): string[] {
  const { document } = window;
  let state = seed;
  const random = (count: number) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fffffff;
    return (state >>> 8) % count;
  };
  const main = document.querySelector("main");
  if (!main) throw new Error("Expected the fixture");
  const pool: Node[] = [];
  const collect = (node: Node): void => {
    pool.push(node);
    node.childNodes.forEach(collect);
  };
  collect(main);
  const pick = () => {
    const node = pool[random(pool.length)];
    if (!node) throw new Error("Expected a node");
    return node;
  };
  const size = (node: Node) =>
    (node.nodeType === 3 ? (node.nodeValue ?? "") : node.childNodes).length;
  const ranges = Array.from({ length: 30 }, () => document.createRange());
  const place = (range: (typeof ranges)[number]) => {
    const [start, end] = [pick(), pick()];
    range.setStart(start, random(size(start) + 1));
    range.setEnd(end, random(size(end) + 1));
  };
  for (const range of ranges) place(range);

  const history: string[] = [];
  for (let step = 0; step < 120; step++) {
    const node = pick();
    const other = pick();
    const action = random(6);
    try {
      if (action === 0) node.parentNode?.removeChild(node);
      else if (action === 1) other.insertBefore(node, other.childNodes[random(3)] ?? null);
      else if (action === 2 && node instanceof window.Text) {
        // Empty text is left out: jsdom's normalize() departs from the DOM standard there.
        if (size(node) > 1 && random(2)) pool.push(node.splitText(1 + random(size(node) - 1)));
        else node.replaceData(random(size(node) + 1), random(3), "xy");
      } else if (action === 3) main.normalize();
      else if (action === 4) place(ranges[random(ranges.length)]!);
      else if (action === 5 && random(4) === 0) other.textContent = "reset";
    } catch (error) {
      // Cycles and leaf parents are refused alike by both implementations.
      if (!(error instanceof window.DOMException)) throw error;
      history.push(error.name);
    }
    history.push(
      ranges
        .map((range) =>
          [
            pool.indexOf(range.startContainer),
            range.startOffset,
            pool.indexOf(range.endContainer),
            range.endOffset,
          ].join(":"),
        )
        .join(" "),
    );
  }
  return history;
}

describe("live ranges", () => {
  it.each([1, 2, 3, 4, 5, 6, 7, 8])("should follow random edits as in jsdom, seed %i", (seed) => {
    // Given
    const windows = [JSDOM, reference.JSDOM].map((DOM) => new DOM(markup).window);

    // When
    const [candidate, expected] = windows.map((window) => replay(window, seed));

    // Then
    expect(candidate).toEqual(expected);
  });

  expectLinear(
    "edits beside many live ranges",
    (size) => {
      const { document } = new JSDOM("<p>held</p><div></div>").window;
      const held = document.querySelector("p");
      const edited = document.querySelector("div");
      if (!held || !edited) throw new Error("Expected the fixture");
      const ranges = Array.from({ length: size }, () => {
        const range = document.createRange();
        range.selectNodeContents(held);
        return range;
      });
      return { edited, ranges };
    },
    ({ edited, ranges }) => {
      for (const { startOffset } of ranges) edited.textContent = `edit ${startOffset}`;
    },
  );
});
