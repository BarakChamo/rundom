// Runs the same edits on RunDOM and the installed jsdom and compares named access on Window, so a miss answered without walking the document never hides an element.
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { JSDOM } from "@run-dom/jsdom";
import { expectLinear } from "./scaling.js";

const require = createRequire(import.meta.url);
const reference: { JSDOM: typeof JSDOM } = require("jsdom");

type Window = JSDOM["window"];
type Document = Window["document"];

/** Keys read after every edit: absent names, element IDs, and name attributes of every kind. */
const keys = [
  "AnimationEvent",
  "ClipboardEvent",
  "late",
  "probe",
  "pic",
  "pic2",
  "f1",
  "fr",
  "fr2",
  "fm",
  "svgid",
  "tpl",
  "anchor",
  "dn",
  "twin",
  "obj",
  "emb",
  "renamed",
];

const fixture = `<!doctype html><body><p id=t>text</p><div id=c></div><span id=s></span><a id=x></a></body>`;

type Edit = (document: Document) => void;
let textEdits = 0;

const byId = (document: Document, id: string) => {
  const element = document.getElementById(id);
  if (!element) throw new Error(`The scene must have #${id}`);
  return element;
};
const append = (document: Document, markup: string) =>
  byId(document, "c").insertAdjacentHTML("beforeend", markup);
const element = (document: Document, tag: string, attributes: Record<string, string>) => {
  const created = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) created.setAttribute(name, value);
  byId(document, "c").append(created);
};
const removeAll = (document: Document, selector: string) => {
  for (const found of document.querySelectorAll(selector)) found.remove();
};

/** Edits that add, remove, rename or reorder name holders, and edits that change no name. */
const edits: Record<string, Edit> = {
  text: (document) => {
    byId(document, "t").textContent = String(++textEdits);
  },
  "unnamed structure": (document) => {
    const span = document.createElement("span");
    byId(document, "c").append(span);
    span.remove();
  },
  "append an element with an id": (document) => element(document, "div", { id: "late" }),
  "remove the element with that id": (document) => removeAll(document, "#late"),
  "set an id": (document) => document.getElementById("s")?.setAttribute("id", "probe"),
  "restore that id": (document) => document.getElementById("probe")?.setAttribute("id", "s"),
  "append a named img": (document) => element(document, "img", { name: "pic" }),
  "rename the img": (document) => document.querySelector("img")?.setAttribute("name", "pic2"),
  "rename through an Attr": (document) => {
    const attr = document.querySelector("img")?.getAttributeNode("name");
    if (attr) attr.value = "renamed";
  },
  "parse a named form": (document) => append(document, "<section><form name=f1></form></section>"),
  "clear the container": (document) => {
    byId(document, "c").innerHTML = "";
  },
  "append a named iframe": (document) => element(document, "iframe", { name: "fr" }),
  "rename the iframe": (document) => document.querySelector("iframe")?.setAttribute("name", "fr2"),
  "append a named frame": (document) => element(document, "frame", { name: "fm" }),
  "remove the frame": (document) => removeAll(document, "frame"),
  "parse an SVG id": (document) => append(document, "<svg><circle id=svgid></circle></svg>"),
  "parse a template id": (document) => append(document, "<template><b id=tpl></b></template>"),
  "parse names that Window ignores": (document) =>
    append(document, "<a name=anchor></a><div name=dn></div>"),
  "parse a shared id": (document) => append(document, "<i id=twin></i><b id=twin></b>"),
  "parse object and embed": (document) =>
    append(document, "<object id=obj></object><embed name=emb>"),
  "move the first child last": (document) => {
    const container = byId(document, "c");
    if (container.firstChild) container.append(container.firstChild);
  },
  "remove an id": (document) => document.querySelector("[id=twin]")?.removeAttribute("id"),
  "remove a name": (document) => document.querySelector("[name]")?.removeAttribute("name"),
};

function label(document: Document, value: unknown): unknown {
  if (value === undefined) return "undefined";
  const frames = [...document.querySelectorAll("iframe, frame")];
  const frame = frames.findIndex((candidate) => Reflect.get(candidate, "contentWindow") === value);
  if (frame >= 0) return `window of frame ${frame}`;
  const all = [...document.getElementsByTagName("*")];
  const position = (node: unknown) => all.findIndex((candidate) => candidate === node);
  if (value && typeof value === "object" && "length" in value && "item" in value)
    return { collection: Reflect.apply(Array.prototype.map, value, [position]) };
  return { element: position(value) };
}

/** Every key's presence and value, each read right after a change that does not touch names. */
function probe(window: Window): unknown {
  return keys.map((key) => {
    // An edit before each read leaves the Window's last index stale, so a miss takes the unwalked path.
    edits.text?.(window.document);
    const has = key in window;
    edits["unnamed structure"]?.(window.document);
    const kind = typeof Reflect.get(window, key);
    edits.text?.(window.document);
    return [key, has, kind, label(window.document, Reflect.get(window, key))];
  });
}

function run(Implementation: typeof JSDOM, markup: string, steps: readonly string[]): unknown[] {
  const { window } = new Implementation(markup);
  try {
    const log: unknown[] = [probe(window)];
    for (const step of steps) {
      edits[step]?.(window.document);
      log.push([step, probe(window)]);
    }
    return log;
  } finally {
    window.close();
  }
}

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

describe("Window named properties", () => {
  it("should match jsdom after each kind of id, name, text and structure edit", () => {
    // Given: a document read through every key once
    // When: each edit runs in turn, with unnamed edits before every read
    const steps = Object.keys(edits);
    // Then: presence, type and value of every key match jsdom
    expect(run(JSDOM, fixture, steps)).toEqual(run(reference.JSDOM, fixture, steps));
  });

  for (const seed of [1, 7, 42]) {
    it(`should match jsdom across a seeded edit sequence (seed ${seed})`, () => {
      // Given: a seeded sequence of edits drawn from every kind
      const next = random(seed);
      const names = Object.keys(edits);
      const steps = Array.from({ length: 60 }, () => names[next(names.length)] ?? "text");
      // When / Then: every read after every edit matches jsdom
      expect(run(JSDOM, fixture, steps)).toEqual(run(reference.JSDOM, fixture, steps));
    });
  }

  it("should forget IDs and names that innerHTML replacement removes, as jsdom does", () => {
    // Given: indexed IDs and names, some shared between the replaced subtree and the rest
    const markup = `<!doctype html><body><div id=c><ul><li id=one><form name=f1 id=shared></form></li><li><img name=pic></li></ul></div><p id=shared></p></body>`;
    const read = (Implementation: typeof JSDOM) => {
      const { window } = new Implementation(markup);
      try {
        const { document } = window;
        const container = byId(document, "c");
        const look = () =>
          ["one", "shared", "f1", "pic", "two"].map((key) => [
            label(document, document.getElementById(key)),
            label(document, Reflect.get(document, key)),
            label(document, Reflect.get(window, key)),
          ]);
        const log = [look()];
        // When: the subtree is cleared, refilled, and cleared again with markup
        container.innerHTML = "";
        log.push(look());
        container.innerHTML = `<b id=two></b><img name=pic id=one>`;
        log.push(look());
        container.innerHTML = "<i></i>";
        log.push(look());
        // Then: every lookup matches jsdom after every replacement
        return log;
      } finally {
        window.close();
      }
    };
    expect(read(JSDOM)).toEqual(read(reference.JSDOM));
  });

  it("should match jsdom when frameset markup adds a named frame", () => {
    // Given: a frameset document whose names were read once
    const markup = "<!doctype html><frameset id=set><frame name=first></frameset>";
    const read = (Implementation: typeof JSDOM) => {
      const { window } = new Implementation(markup);
      try {
        const set = byId(window.document, "set");
        const before = ["first", "second"].map((key) => key in window);
        // When: fragment parsing in the frameset adds a frame, then an unnamed edit follows
        set.insertAdjacentHTML("beforeend", "<frame name=second>");
        set.append(window.document.createComment("c"));
        // Then: the new frame's name resolves to its window as in jsdom
        const frame = window.document.querySelectorAll("frame")[1];
        const frameWindow = frame && Reflect.get(frame, "contentWindow");
        return [before, "second" in window, Reflect.get(window, "second") === frameWindow];
      } finally {
        window.close();
      }
    };
    expect(read(JSDOM)).toEqual(read(reference.JSDOM));
  });
});

describe("Window named properties scaling", () => {
  const page = (size: number) => {
    const rows = Array.from({ length: size }, (_, index) => `<li id=r${index}>${index}</li>`);
    const { window } = new JSDOM(
      `<!doctype html><body><p id=t></p><ul>${rows.join("")}</ul></body>`,
    );
    return { window, size };
  };
  // Given n rows, when each of n text edits is followed by a missing Window key, then time grows
  // linearly, which holds only while a miss costs no document walk.
  expectLinear(
    "edits text, then reads a missing Window key",
    page,
    ({ window, size }) => {
      const text = byId(window.document, "t");
      let found = 0;
      for (let index = 0; index < size; index++) {
        text.textContent = String(index);
        if (Reflect.get(window, "AnimationEvent") !== undefined) found++;
      }
      return found;
    },
    ({ window }) => window.close(),
  );
  // Given n rows, when each of n insertions is followed by a read of one unique ID, then time
  // grows linearly, which holds only while the hit costs no document walk.
  expectLinear(
    "appends an element, then reads an ID as a Window key",
    page,
    ({ window, size }) => {
      const text = byId(window.document, "t");
      for (let index = 0; index < size; index++) {
        text.append(window.document.createElement("i"));
        if (Reflect.get(window, "r7") === undefined) throw new Error("Expected #r7");
      }
      text.replaceChildren();
    },
    ({ window }) => window.close(),
  );
});
