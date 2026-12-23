// Replays random Selection calls on RunDOM and jsdom, and checks which Range objects script can tell apart.
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { JSDOM } from "@run-dom/jsdom";

const require = createRequire(import.meta.url);
const reference: { JSDOM: typeof JSDOM } = require("jsdom");

/** Applies the same seeded calls to one document; ranges print as the order script first saw them in. */
function replay(Implementation: typeof JSDOM, seed: number): string[] {
  const { window } = new Implementation("<p>hello</p><p>big <b>world</b></p>");
  const { document } = window;
  const selection = document.getSelection();
  if (!selection) throw new Error("Expected a selection");
  let state = seed;
  const random = (count: number) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fffffff;
    return (state >>> 8) % count;
  };
  const texts = [...document.querySelectorAll("p, b")].map((element) => element.firstChild);
  const seen = [document.createRange()];

  const history: string[] = [];
  for (let step = 0; step < 150; step++) {
    const node = texts[random(texts.length)];
    const other = texts[random(texts.length)];
    if (!node || !other) throw new Error("Expected text");
    const action = random(10);
    try {
      if (action < 2) selection.collapse(node, random(4));
      else if (action < 4) selection.extend(node, random(4));
      else if (action === 4) selection.setBaseAndExtent(node, random(4), other, random(4));
      else if (action === 5) selection.collapseToStart();
      else if (action === 6) selection.addRange(seen[random(seen.length)]!);
      else if (action === 7 && random(3) === 0) selection.removeAllRanges();
      else if (action === 8) seen[random(seen.length)]!.setStart(node, random(4));
      else if (action === 9) {
        const range = selection.getRangeAt(0);
        if (!seen.includes(range)) seen.push(range);
        history.push(`range ${seen.indexOf(range)}`);
      }
    } catch (error) {
      history.push(
        error instanceof Error ? error.name : String(Reflect.get(Object(error), "name")),
      );
    }
    const at = (point: (typeof texts)[number]) => texts.indexOf(point);
    history.push(
      [
        action,
        at(selection.anchorNode as (typeof texts)[number]),
        selection.anchorOffset,
        at(selection.focusNode as (typeof texts)[number]),
        selection.focusOffset,
        ...seen.map((range) => `${range.startOffset}-${range.endOffset}`),
      ].join(" "),
    );
  }
  window.close();
  return history;
}

describe("Selection", () => {
  it("moves and replaces its range as jsdom does, whether or not script holds it", () => {
    for (let seed = 1; seed <= 12; seed++) {
      // Given: the same document and selection calls for both engines
      // When: the calls run, with some ranges held by script between them
      const actual = replay(JSDOM, seed);
      const expected = replay(reference.JSDOM, seed);
      // Then: boundaries, range identities and held ranges match at every step
      expect(actual, `seed ${seed}`).toEqual(expected);
    }
  });

  it("reports a move or a turn of a range script never held, and nothing for the same place", async () => {
    // Given: a selection whose range script never read
    const { window } = new JSDOM("<p>hello</p>");
    const { document } = window;
    const text = document.querySelector("p")?.firstChild;
    const selection = document.getSelection();
    if (!text || !selection) throw new Error("Expected the fixture");
    let events = 0;
    document.addEventListener("selectionchange", () => events++);
    const eventsAfter = async (change: () => void) => {
      events = 0;
      change();
      await new Promise((resolve) => setTimeout(resolve, 5));
      return events;
    };
    selection.setBaseAndExtent(text, 1, text, 3);
    await eventsAfter(() => {});
    // When: it stays, moves, turns around and stays again
    const counts = [
      await eventsAfter(() => selection.setBaseAndExtent(text, 1, text, 3)),
      await eventsAfter(() => selection.extend(text, 4)),
      await eventsAfter(() => selection.setBaseAndExtent(text, 4, text, 1)),
      await eventsAfter(() => selection.setBaseAndExtent(text, 4, text, 1)),
    ];
    // Then: only the move and the turn dispatch selectionchange
    expect(counts).toEqual([0, 1, 1, 0]);
    window.close();
  });
});
