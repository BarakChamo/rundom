// Pins positional selector matching to jsdom across random child-list edits, and guards early-exit pseudo-classes against quadratic cost.
import { createRequire } from "node:module";
import { JSDOM } from "@run-dom/jsdom";
import { describe, expect, it } from "vitest";
import { expectLinear } from "./scaling.js";

const require = createRequire(import.meta.url);
const reference: { JSDOM: typeof JSDOM } = require("jsdom");

type Window = JSDOM["window"];
type Node = InstanceType<Window["Node"]>;
type Element = InstanceType<Window["Element"]>;
type Document = InstanceType<Window["Document"]>;

interface ListFixture {
  readonly window: Window;
  readonly items: readonly Element[];
}

// Each fixture holds this many times the helper's size, so a native scan's quadratic term shows.
const SPREAD = 2;

/** A `<ul>` of `size * SPREAD` children cycling `<li>`, `<li>`, `<p>`, each followed by a text node. */
const list = (size: number): ListFixture => {
  const { window } = new JSDOM("<ul></ul>");
  const parent = window.document.querySelector("ul");
  if (!parent) throw new Error("Expected the list");
  for (let index = 0; index < size * SPREAD; index++)
    parent.append(window.document.createElement(index % 3 === 2 ? "p" : "li"), " ");
  return { window, items: elementsOf(parent) };
};

/** Live collections iterate as possibly undefined; these copies hold only present members. */
const elementsOf = (parent: Element): Element[] =>
  Array.from(parent.children).filter((item): item is Element => item !== undefined);
const nodesOf = (parent: Node): Node[] =>
  Array.from(parent.childNodes).filter((node): node is Node => node !== undefined);

const close = ({ window }: ListFixture): void => window.close();

const countMatches =
  (selector: string) =>
  ({ items }: ListFixture): number => {
    let count = 0;
    for (const item of items) if (item.matches(selector)) count++;
    return count;
  };

describe("Element.matches positional pseudo-classes", () => {
  // Each check decides from the nearest siblings, so a whole-list loop stays linear.
  expectLinear(
    "matches(':first-child') over every child",
    list,
    countMatches(":first-child"),
    close,
  );
  expectLinear("matches(':last-child') over every child", list, countMatches(":last-child"), close);
  expectLinear("matches(':only-child') over every child", list, countMatches(":only-child"), close);
  expectLinear(
    "matches(':first-of-type') over mixed tags",
    list,
    countMatches(":first-of-type"),
    close,
  );
  expectLinear(
    "matches(':last-of-type') over mixed tags",
    list,
    countMatches(":last-of-type"),
    close,
  );
  expectLinear(
    "matches(':nth-child(-n+3)') over every child",
    list,
    countMatches(":nth-child(-n+3)"),
    close,
  );
  expectLinear("matches('li + li') over every child", list, countMatches("li + li"), close);
  // Stepped forms read positions the Window caches per parent until its next structure change.
  expectLinear(
    "matches(':nth-child(2n+1)') over every child",
    list,
    countMatches(":nth-child(2n+1)"),
    close,
  );
  expectLinear(
    "matches(':nth-last-child(2n+1)') over every child",
    list,
    countMatches(":nth-last-child(2n+1)"),
    close,
  );
  expectLinear(
    "matches(':nth-of-type(2n+1)') over mixed tags",
    list,
    countMatches(":nth-of-type(2n+1)"),
    close,
  );
  expectLinear(
    "querySelectorAll('li:nth-child(odd)') on a fresh list",
    list,
    ({ window }) => {
      // A child-list edit drops the query result cache, so each run matches anew.
      window.document.body?.append("");
      return window.document.querySelectorAll("li:nth-child(odd)").length;
    },
    close,
  );
});

/** `size * SPREAD` list items under a stylesheet whose only rule is a stepped `:nth-child`. */
const styledList = (size: number): ListFixture => {
  const items = "<li></li>".repeat(size * SPREAD);
  const { window } = new JSDOM(
    `<style>li:nth-child(odd) { margin-left: 1px }</style><ul>${items}</ul>`,
  );
  const parent = window.document.querySelector("ul");
  if (!parent) throw new Error("Expected the list");
  return { window, items: elementsOf(parent) };
};

describe("computed style under stepped :nth-child", () => {
  // Stylesheet matching reads the same cached positions as Window queries.
  expectLinear(
    "getComputedStyle under li:nth-child(odd) for every item after a child-list edit",
    styledList,
    ({ window, items }) => {
      // A child-list edit drops computed frames and cached positions, so each run matches anew.
      window.document.body?.append("");
      let total = 0;
      for (const item of items)
        total += window.getComputedStyle(item).getPropertyValue("margin-left").length;
      return total;
    },
    close,
  );

  it("should match jsdom after child-list edits", () => {
    // Given: 40 items under li:nth-child(odd), each item's style read once.
    // When: items are inserted, removed, moved and replaced, with every item read after each edit.
    // Then: every read equals jsdom's.
    const observe = (Constructor: typeof JSDOM): string[] => {
      const { window } = new Constructor(
        `<style>li:nth-child(odd) { margin-left: 1px } li:nth-child(3n+1) { margin-right: 2px }</style><ul>${"<li></li>".repeat(40)}</ul>`,
      );
      try {
        const { document } = window;
        const parent = document.querySelector("ul");
        if (!parent) throw new Error("Expected the list");
        const read = (): string =>
          elementsOf(parent)
            .map((item) => {
              const style = window.getComputedStyle(item);
              return `${style.getPropertyValue("margin-left")} ${style.getPropertyValue("margin-right")}`;
            })
            .join(",");
        const edits: (() => void)[] = [
          () => parent.prepend(document.createElement("li")),
          () => parent.firstElementChild?.remove(),
          () => parent.insertBefore(document.createElement("p"), parent.children[7] ?? null),
          () => parent.append(parent.children[3] ?? ""),
          () => parent.children[10]?.replaceWith(document.createElement("li"), "text"),
          () => parent.insertAdjacentHTML("afterbegin", "<li></li><li></li><!--c-->"),
          () => parent.replaceChildren(...elementsOf(parent).reverse()),
          () => (parent.innerHTML = "<li></li>".repeat(25)),
        ];
        return [read(), ...edits.map((edit) => (edit(), read()))];
      } finally {
        window.close();
      }
    };
    expect(observe(JSDOM)).toEqual(observe(reference.JSDOM));
  });
});

/** A deterministic 32-bit generator, so both implementations replay one edit script. */
function random(seed: number): (bound: number) => number {
  let state = seed >>> 0;
  return (bound) => {
    state = (Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x9e3779b9) >>> 0;
    state ^= state >>> 13;
    return (state >>> 0) % Math.max(bound, 1);
  };
}

const SELECTORS = [
  ":nth-child(2n+1)",
  ":nth-child(odd)",
  ":nth-last-child(3n)",
  ":nth-of-type(2n+1)",
  ":nth-last-of-type(2)",
  ":first-child",
  ":last-child",
  ":only-child",
  ":first-of-type",
  ":last-of-type",
  ":only-of-type",
  ":nth-child(-n+3)",
  ":nth-child(0n+2)",
  ":nth-last-child(-n+2):not(:first-child)",
  "li + li",
  "p ~ li",
  "li:nth-child(2n of li)",
  ":nth-child(3n+2)",
  ":nth-last-child(2n+1)",
  ":nth-of-type(3n)",
  ":nth-last-of-type(2n+1)",
  ":nth-child(-2n+5)",
  "li:nth-of-type(even):not(:nth-last-child(3n+1))",
  ":nth-child(odd) + :nth-child(even)",
  ":nth-child(-n+3 of li)",
  ":nth-last-child(odd of li, span)",
  ":nth-child(even of .x)",
  "*|*:nth-of-type(2n+1)",
  "*|li:nth-last-of-type(odd)",
];

const STYLE = `
p { margin: 0 }
li:nth-child(odd) { margin-left: 1px }
:first-child { margin-right: 2px }
li:last-child { margin-top: 3px }
p:nth-of-type(2n) { margin-bottom: 4px }
:only-child { padding-left: 5px }
li:nth-last-child(-n+2) { padding-right: 6px }
li + li { padding-top: 7px }
`;
const STYLED = [
  "margin-left",
  "margin-right",
  "margin-top",
  "margin-bottom",
  "padding-left",
  "padding-right",
  "padding-top",
] as const;
const TAGS = ["li", "li", "p", "span"] as const;
const SVG = "http://www.w3.org/2000/svg";

/** Replays a seeded edit script, returning one observation of every positional query per step. */
function replay(Constructor: typeof JSDOM, seed: number, steps: number): string[] {
  const { window } = new Constructor(`<style>${STYLE}</style><div id=a></div><div id=b></div>`);
  // Moves into a second document and a second Window adopt nodes across documents and Windows.
  const other = new Constructor("<div id=d></div>").window;
  try {
    const { document } = window;
    const next = random(seed);
    const byId = (owner: Document, id: string): Element => {
      const parent = owner.getElementById(id);
      if (!parent) throw new Error(`Expected #${id}`);
      return parent;
    };
    const styled = [byId(document, "a"), byId(document, "b")];
    const second = document.implementation.createHTMLDocument("");
    second.body?.append(Object.assign(second.createElement("div"), { id: "c" }));
    const parents = [...styled, byId(second, "c"), byId(other.document, "d")];
    const pick = <T>(values: readonly T[]): T | undefined => values[next(values.length)];
    const anyParent = (): Element => {
      const parent = pick(parents);
      if (!parent) throw new Error("Expected a parent");
      return parent;
    };
    const childOf = (parent: Element): Node | null => pick(nodesOf(parent)) ?? null;
    const fresh = (): Node => {
      const kind = next(9);
      if (kind === 4) return document.createTextNode(next(3) ? "t" : "");
      if (kind === 5) return document.createComment("c");
      // Same local names in other namespaces, so typed positions must compare namespaces.
      if (kind === 6) return document.createElementNS(SVG, "li");
      if (kind === 7) return document.createElementNS("urn:x", "x:li");
      const element = document.createElement(pick(TAGS) ?? "li");
      if (kind === 8) element.className = "x";
      return element;
    };
    const markup = (): string => {
      let html = "";
      for (let count = next(24); count > 0; count--)
        html += [`<li></li>`, `<p></p>`, `x`, `<!--c-->`, `<span>s</span>`, `<li class=x></li>`][
          next(6)
        ];
      return html;
    };
    const edits: ((parent: Element) => void)[] = [
      (parent) => parent.insertBefore(fresh(), childOf(parent)),
      (parent) => parent.append(fresh(), fresh(), fresh()),
      (parent) => {
        const child = childOf(parent);
        if (child) parent.removeChild(child);
      },
      (parent) => {
        const moving = childOf(parent);
        const target = anyParent();
        if (moving) target.insertBefore(moving, childOf(target));
      },
      (parent) => {
        const old = childOf(parent);
        if (old) parent.replaceChild(fresh(), old);
      },
      (parent) => {
        parent.innerHTML = markup();
      },
      (parent) => {
        const kept = nodesOf(parent).filter(() => next(2) === 0);
        parent.replaceChildren(...kept.reverse(), fresh());
      },
      (parent) => {
        const child = pick(elementsOf(parent));
        if (child) child.textContent = next(2) ? "inner" : "";
        else parent.textContent = "only text";
      },
      (parent) => parent.normalize(),
      (parent) => {
        const count = parent.childNodes.length;
        const range = (parent.ownerDocument ?? document).createRange();
        const start = next(count + 1);
        range.setStart(parent, start);
        range.setEnd(parent, Math.min(count, start + next(4)));
        range.deleteContents();
      },
      (parent) => parent.insertAdjacentHTML("afterbegin", markup()),
    ];
    const observe = (step: number): string => {
      const parts: string[] = [];
      for (const parent of parents) {
        parts.push(parent.innerHTML);
        const items = elementsOf(parent);
        for (const selector of SELECTORS) {
          parts.push(items.map((item) => (item.matches(selector) ? 1 : 0)).join(""));
          parts.push(
            Array.from(parent.querySelectorAll(`:scope > ${selector}`), (item) =>
              item ? items.indexOf(item) : -2,
            ).join(","),
          );
          parts.push(items.map((item) => (item.closest(selector) ? 1 : 0)).join(""));
        }
        // Computed style is the slowest observation, so it runs on a stride.
        if (step % 8 === 0 && styled.includes(parent))
          for (const item of items) {
            const style = window.getComputedStyle(item);
            parts.push(STYLED.map((name) => style.getPropertyValue(name)).join(" "));
          }
      }
      return parts.join("\n");
    };
    const observations: string[] = [];
    for (let step = 0; step < steps; step++) {
      const parent = anyParent();
      // Small lists grow first, so most steps exercise lists longer than a direct scan's cutoff.
      const edit = parent.childNodes.length < 20 ? edits[next(2)] : pick(edits);
      edit?.(parent);
      if (parent.childNodes.length > 60) parent.replaceChildren(...nodesOf(parent).slice(0, 30));
      observations.push(observe(step));
    }
    return observations;
  } finally {
    window.close();
    other.close();
  }
}

describe("positional selectors under random child-list edits", () => {
  it.each([1, 2, 3])(
    "match jsdom after every edit of script %i",
    (seed) => {
      // Given: one seeded script of insert, remove, move (also into another document and another
      // Window), replace, innerHTML, replaceChildren, textContent, normalize and Range edits over
      // children in three namespaces, replayed on both implementations.
      const steps = 500;
      // When: every positional query is observed after each edit.
      const actual = replay(JSDOM, seed, steps);
      const expected = replay(reference.JSDOM, seed, steps);
      // Then: the first diverging step, if any, is reported with both observations.
      const step = actual.findIndex((observation, index) => observation !== expected[index]);
      expect(actual[step] ?? "").toBe(expected[step] ?? "");
      expect(step).toBe(-1);
      expect(actual).toHaveLength(steps);
    },
    120_000,
  );
});
