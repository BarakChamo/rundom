// Guards DOM operations against accidental quadratic cost by comparing their time at two fixture sizes.
import { JSDOM } from "@run-dom/jsdom";
import { describe, expect, it } from "vitest";
import { expectLinear, measureScaling } from "./scaling.js";

type Element = InstanceType<JSDOM["window"]["Element"]>;
type ChildNode = InstanceType<JSDOM["window"]["Node"]>;
type Text = InstanceType<JSDOM["window"]["Text"]>;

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

/** Builds a `<ul>` of `size` `<li class=x>` children in its own Window. */
const classListOf = (size: number): ListFixture => {
  const { window } = new JSDOM(`<ul>${"<li class=x></li>".repeat(size)}</ul>`);
  const list = window.document.querySelector("ul");
  if (!list) throw new Error("Expected the list fixture");
  return { window, list };
};

const closeList = ({ window }: { readonly window: JSDOM["window"] }): void => window.close();

interface TextFixture {
  readonly window: JSDOM["window"];
  readonly texts: readonly Text[];
}

/** Builds a `<p>` of `size` repetitions of `unit` and collects its text nodes. */
const textsOf =
  (unit: string) =>
  (size: number): TextFixture => {
    const { window } = new JSDOM(`<p>${unit.repeat(size)}</p>`);
    const paragraph = window.document.querySelector("p");
    if (!paragraph) throw new Error("Expected the paragraph fixture");
    const texts = Array.from(paragraph.childNodes).filter(
      (node): node is Text => node instanceof window.Text,
    );
    return { window, texts };
  };

/** Builds a `<p>` holding `size` adjacent text nodes, which the parser alone would merge. */
const adjacentTextsOf = (size: number): TextFixture => {
  const { window } = new JSDOM("<p></p>");
  const paragraph = window.document.querySelector("p");
  if (!paragraph) throw new Error("Expected the paragraph fixture");
  const texts = Array.from({ length: size }, () => window.document.createTextNode("t"));
  for (const text of texts) paragraph.appendChild(text);
  return { window, texts };
};

interface SparesFixture extends ListFixture {
  readonly spares: readonly Element[];
}

/** Builds a list of `size` items plus `size` detached items to insert. */
const withSpares = (size: number): SparesFixture => {
  const fixture = listOf(size);
  const spares = Array.from({ length: size }, () => fixture.window.document.createElement("li"));
  return { ...fixture, spares };
};

interface ElementsFixture {
  readonly window: JSDOM["window"];
  readonly elements: readonly Element[];
}

/** Builds a Window from `markup` and collects the elements `selector` matches. */
const elementsOf =
  (markup: (size: number) => string, selector: string) =>
  (size: number): ElementsFixture => {
    const { window } = new JSDOM(markup(size));
    const elements = Array.from(window.document.querySelectorAll(selector)).filter(
      (node): node is Element => node instanceof window.Element,
    );
    return { window, elements };
  };

/** A form of `size` labels, each pointing by id at the input after it. */
const labelledInputs = (size: number): string =>
  `<form>${range(size)
    .map((index) => `<label for=i${index}>x</label><input id=i${index}>`)
    .join("")}</form>`;

/** A table body of `size` rows, each holding two cells, separated by whitespace text. */
const tableRowsMarkup = (size: number): string =>
  `<table><tbody>${"<tr><td>a</td> <td>b</td></tr>\n".repeat(size)}</tbody></table>`;

/** One table row of `size` cells separated by whitespace text. */
const tableCellsMarkup = (size: number): string =>
  `<table><tr>${"<td>a</td>\n".repeat(size)}</tr></table>`;

/** A form of `size` named inputs. */
const namedInputsMarkup = (size: number): string =>
  `<form>${range(size)
    .map((index) => `<input name=n${index}>`)
    .join("")}</form>`;

describe("DOM operation scaling", () => {
  // Each case: given a list of n items, when the operation runs at two sizes, then time grows linearly.
  expectLinear(
    "counts getElementsByTagName matches once per item with no mutation between calls",
    listOf,
    ({ list }) => {
      let total = 0;
      for (let index = 0; index < list.childElementCount; index++)
        total += list.getElementsByTagName("li").length;
      return total;
    },
    closeList,
  );

  expectLinear(
    "counts getElementsByClassName matches once per item with no mutation between calls",
    classListOf,
    ({ list }) => {
      let total = 0;
      for (let index = 0; index < list.childElementCount; index++)
        total += list.getElementsByClassName("x").length;
      return total;
    },
    closeList,
  );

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

  expectLinear(
    "indexes every child through a held children collection",
    listOf,
    ({ list }) => {
      const children = list.children;
      let seen = 0;
      for (let index = 0; index < children.length; index++) if (children[index]) seen++;
      return seen;
    },
    closeList,
  );

  expectLinear(
    "reads children.length once per child",
    listOf,
    ({ list }) => {
      let total = 0;
      for (let index = 0; index < list.childNodes.length; index++) total += list.children.length;
      return total;
    },
    closeList,
  );

  expectLinear(
    "copies children with Array.from",
    listOf,
    ({ list }) => Array.from(list.children).length,
    closeList,
  );

  expectLinear(
    "reads childElementCount once per child",
    listOf,
    ({ list }) => {
      let total = 0;
      for (let index = 0; index < list.childNodes.length; index++) total += list.childElementCount;
      return total;
    },
    closeList,
  );

  expectLinear(
    "walks firstChild then nextSibling",
    listOf,
    ({ list }) => {
      let seen = 0;
      for (let node = list.firstChild; node; node = node.nextSibling) seen++;
      return seen;
    },
    closeList,
  );

  expectLinear(
    "walks lastChild then previousSibling",
    listOf,
    ({ list }) => {
      let seen = 0;
      for (let node = list.lastChild; node; node = node.previousSibling) seen++;
      return seen;
    },
    closeList,
  );

  expectLinear(
    "walks firstElementChild then nextElementSibling",
    listOf,
    ({ list }) => {
      let seen = 0;
      for (let node = list.firstElementChild; node; node = node.nextElementSibling) seen++;
      return seen;
    },
    closeList,
  );

  expectLinear(
    "walks lastElementChild then previousElementSibling",
    listOf,
    ({ list }) => {
      let seen = 0;
      for (let node = list.lastElementChild; node; node = node.previousElementSibling) seen++;
      return seen;
    },
    closeList,
  );

  expectLinear(
    "reads wholeText of every text node separated by elements",
    textsOf("t<b></b>"),
    ({ texts }) => {
      let length = 0;
      for (const text of texts) length += text.wholeText.length;
      return length;
    },
    closeList,
  );

  expectLinear(
    "reads wholeText of the first, middle and last adjacent text node",
    adjacentTextsOf,
    ({ texts }) => {
      const picks = [texts[0], texts[texts.length >> 1], texts.at(-1)];
      return picks.reduce((length, text) => length + (text?.wholeText.length ?? 0), 0);
    },
    closeList,
  );

  expectLinear(
    "removes every child from the back, then appends them again",
    listOf,
    ({ list }) => {
      const removed: ChildNode[] = [];
      for (let last = list.lastChild; last; last = list.lastChild)
        removed.push(list.removeChild(last));
      for (let index = removed.length - 1; index >= 0; index--)
        list.appendChild(removed[index] as ChildNode);
      return removed.length;
    },
    closeList,
  );

  expectLinear(
    "inserts after and before the middle child",
    withSpares,
    ({ list, spares }) => {
      const middle = list.children[list.children.length >> 1];
      const [after, before] = spares;
      if (!middle || !after || !before) throw new Error("Expected a middle child and two spares");
      middle.after(after);
      middle.before(before);
      after.remove();
      before.remove();
      return list.childNodes.length;
    },
    closeList,
  );

  expectLinear(
    "reads control and form of every label that names its control by id",
    elementsOf(labelledInputs, "label"),
    ({ window, elements }) => {
      let found = 0;
      for (const label of elements)
        if (label instanceof window.HTMLLabelElement && label.control && label.form) found++;
      return found;
    },
    closeList,
  );

  expectLinear(
    "reads rowIndex and sectionRowIndex of every row",
    elementsOf(tableRowsMarkup, "tr"),
    ({ window, elements }) => {
      let total = 0;
      for (const row of elements)
        if (row instanceof window.HTMLTableRowElement) total += row.rowIndex + row.sectionRowIndex;
      return total;
    },
    closeList,
  );

  expectLinear(
    "reads cellIndex of every cell in one row",
    elementsOf(tableCellsMarkup, "td"),
    ({ window, elements }) => {
      let total = 0;
      for (const cell of elements)
        if (cell instanceof window.HTMLTableCellElement) total += cell.cellIndex;
      return total;
    },
    closeList,
  );

  expectLinear(
    "reads form.elements.length and a named control once per input",
    elementsOf(namedInputsMarkup, "form"),
    ({ window, elements }) => {
      const [form] = elements;
      if (!(form instanceof window.HTMLFormElement)) throw new Error("Expected the form fixture");
      let found = 0;
      for (let index = 0; index < form.length; index++)
        if (form.elements.length && form.elements.namedItem(`n${index}`)) found++;
      return found;
    },
    closeList,
  );

  expectLinear(
    "reads a style beside a :has() rule after each sibling is appended",
    elementsOf(
      (size) =>
        `<!doctype html><style>#subject:has(~ div .x) { color: red }</style><i id=subject></i>${"<span></span>".repeat(size)}`,
      "#subject",
    ),
    ({ window, elements: [subject] }) => {
      if (!subject) throw new Error("Expected the :has() subject");
      const { document } = window;
      for (let index = 0; index < 8; index++) {
        document.body?.append(document.createElement("span"));
        void window.getComputedStyle(subject).color;
      }
    },
    closeList,
  );

  expectLinear(
    "reads styles that revert their layer from every sibling",
    elementsOf(
      (size) =>
        `<!doctype html><style>@layer { li { color: green } } @layer { li { all: revert-layer } }</style><ul>${"<li></li>".repeat(size)}</ul>`,
      "li",
    ),
    ({ window, elements }) => {
      for (const element of elements) void window.getComputedStyle(element).color;
    },
    closeList,
  );
});
