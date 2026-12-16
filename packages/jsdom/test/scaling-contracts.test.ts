// Guards DOM operations against accidental quadratic cost by comparing their time at two fixture sizes.
import { JSDOM } from "@run-dom/jsdom";
import { describe, expect, it } from "vitest";
import { expectLinear, measureScaling } from "./scaling.js";

type Element = InstanceType<JSDOM["window"]["Element"]>;

const range = (size: number): number[] => Array.from({ length: size }, (_, index) => index);

describe("measureScaling", () => {
  it("reports a lookup inside a loop as non-linear", () => {
    // Given: each item is found by scanning the whole array again.
    // When: the gate compares the two fixture sizes.
    const verdict = measureScaling(range, (items) => {
      let found = 0;
      for (const item of items) found += items.indexOf(item);
      return found;
    });
    // Then: the time grows faster than the size.
    expect(verdict.linear, `ratio ${verdict.ratio}`).toBe(false);
  });

  it("reports a single pass as linear", () => {
    // Given: each item is visited once.
    // When: the gate compares the two fixture sizes.
    const verdict = measureScaling(range, (items) => {
      let total = 0;
      for (const item of items) total += item;
      return total;
    });
    // Then: the time grows with the size.
    expect(verdict.linear, `ratio ${verdict.ratio}`).toBe(true);
  });
});

interface ListFixture {
  readonly window: JSDOM["window"];
  readonly list: Element;
}

/** Builds a `<ul>` of `size` `<li>` children in its own Window. */
const listOf = (size: number): ListFixture => {
  const { window } = new JSDOM(`<ul>${"<li></li>".repeat(size)}</ul>`);
  const list = window.document.querySelector("ul");
  if (!list) throw new Error("Expected the list fixture");
  return { window, list };
};

const closeList = ({ window }: ListFixture): void => window.close();

describe("DOM operation scaling", () => {
  // Each case: given a list of n items, when the operation runs at two sizes, then time grows linearly.
  expectLinear(
    "indexes every child through a held childNodes list",
    listOf,
    ({ list }) => {
      const nodes = list.childNodes;
      let seen = 0;
      for (let index = 0; index < nodes.length; index++) if (nodes[index]) seen++;
      return seen;
    },
    closeList,
  );

  expectLinear(
    "indexes every match through a held querySelectorAll result",
    listOf,
    ({ list }) => {
      const items = list.querySelectorAll("li");
      let seen = 0;
      for (let index = 0; index < items.length; index++) if (items[index]) seen++;
      return seen;
    },
    closeList,
  );

  expectLinear(
    "counts querySelectorAll matches",
    listOf,
    ({ list }) => list.querySelectorAll("li").length,
    closeList,
  );
});
