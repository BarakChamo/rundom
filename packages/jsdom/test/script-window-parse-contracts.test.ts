// Checks that script-enabled Windows over markup without <script> load alike on the inactive and the live parser, and against jsdom.
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { JSDOM, VirtualConsole } from "@run-dom/jsdom";

const require = createRequire(import.meta.url);
const reference: { JSDOM: typeof JSDOM; VirtualConsole: typeof VirtualConsole } = require("jsdom");

type Options = NonNullable<ConstructorParameters<typeof JSDOM>[1]>;

const css = `data:text/css,${encodeURIComponent("#p{color:rgb(4,5,6)}")}`;
const gif = "data:image/gif;base64,R0lGODlhAQABAAAAACw=";

/** Markup per construct. None contains `<script`; each also runs with a script appended. */
const markups: Record<string, string> = {
  "no markup": "",
  "Vitest's doctype": "<!DOCTYPE html>",
  "plain content": `<!doctype html><title>t</title><p id=p class=a>x</p>`,
  "a parsed style": `<style>#p{color:rgb(1,2,3)}</style><p id=p>x</p>`,
  "a stylesheet link": `<link rel=stylesheet href="${css}"><p id=p>x</p>`,
  "an image": `<img id=i src="${gif}"><p id=p>x</p>`,
  "noscript in head and body": `<head><noscript><style>#p{color:rgb(9,9,9)}</style></noscript></head><body><noscript><b>n</b></noscript><p id=p>x</p>`,
  "a template": `<template id=t><span>in</span></template>`,
  "a custom element defined later": `<x-later id=x></x-later>`,
  "an inline handler": `<button id=h onclick="window.__h = (window.__h || 0) + 1">b</button>`,
  "a body onload handler": `<body onload="window.__bodyload = document.readyState"><p id=p>x</p>`,
  "a base element": `<base href="http://example.com/dir/"><a id=a href="x">a</a><style>#p{background-image:url(i.png)}</style><p id=p>x</p>`,
  "a meta refresh": `<meta http-equiv=refresh content="0;url=http://example.com/"><p id=p>x</p>`,
  "a javascript: URL": `<a id=j href="javascript:window.__j=1">j</a>`,
  "an iframe with an encoded srcdoc script": `<iframe id=f srcdoc="&lt;script&gt;parent.__f = 1&lt;/script&gt;"></iframe>`,
  "an iframe and a stylesheet link": `<link rel=stylesheet href="${css}"><iframe id=f srcdoc="&lt;script&gt;parent.__f = parent.getComputedStyle(parent.document.getElementById('p')).color&lt;/script&gt;"></iframe><p id=p>x</p>`,
  "a frameset": `<frameset><frame id=f src="about:blank"></frameset>`,
  "an object and an embed": `<object id=o data="data:text/html,x"></object><embed id=e src="data:text/html,x">`,
  "open details": `<details id=d open><summary>s</summary>d</details>`,
  "SVG content": `<svg><circle r=1></circle></svg>`,
  "checked radios": `<form id=fm><input type=radio name=r checked><input type=radio name=r checked></form>`,
  "a declarative shadow root": `<div id=ds><template shadowrootmode=open><b>s</b></template></div>`,
  "an encoded script": `<p id=p>&lt;script&gt;window.__s = 1&lt;/script&gt;</p>`,
};

const withScript: Record<string, string> = {
  "an HTML script": `<script>window.__s = String(document.currentScript && document.currentScript.tagName)</script>`,
  "an SVG script": `<svg><script>window.__s = "svg"</script></svg>`,
  "a script in a raw srcdoc": `<iframe srcdoc="<script>parent.__s = 'srcdoc'</script>"></iframe>`,
  "a script in a template": `<template><script>window.__s = "template"</script></template>`,
  "a script in a comment": `<!-- <script>window.__s = "comment"</script> -->`,
};

const optionSets: Record<string, Options> = {
  dangerously: { runScripts: "dangerously" },
  "outside-only": { runScripts: "outside-only" },
  "Vitest's options": {
    runScripts: "dangerously",
    pretendToBeVisual: true,
    url: "http://localhost:3000/",
  },
  "usable resources": { runScripts: "dangerously", resources: "usable" },
  "node locations": { runScripts: "dangerously", includeNodeLocations: true },
};

type Implementation = { JSDOM: typeof JSDOM; VirtualConsole: typeof VirtualConsole };
type Window = JSDOM["window"];

function snapshot(dom: JSDOM, includeNodeLocations: boolean): Record<string, unknown> {
  const w: Window = dom.window,
    d = w.document,
    p = d.getElementById("p");
  const globals = Object.fromEntries(
    ["__s", "__f", "__h", "__j", "__bodyload"].map((name): [string, unknown] => [
      name,
      Reflect.get(w, name),
    ]),
  );
  return {
    readyState: d.readyState,
    serialized: dom.serialize(),
    sheets: d.styleSheets.length,
    color: p ? w.getComputedStyle(p).color : null,
    background: p ? w.getComputedStyle(p).getPropertyValue("background-image") : null,
    currentScript: d.currentScript === null ? null : "set",
    noscript: [...d.querySelectorAll("noscript")].map((node) =>
      [...node.childNodes].map((child) => child.nodeType),
    ),
    shadow: d.getElementById("ds")?.shadowRoot?.innerHTML ?? null,
    href: [...d.querySelectorAll("a")].map((a) =>
      a instanceof w.HTMLAnchorElement ? a.href : null,
    ),
    radios: [...d.querySelectorAll("input")].map((input) =>
      input instanceof w.HTMLInputElement ? input.checked : null,
    ),
    details: [...d.querySelectorAll("details")].map((node) =>
      node instanceof w.HTMLDetailsElement ? node.open : null,
    ),
    frames: w.frames.length,
    location: includeNodeLocations
      ? JSON.stringify(dom.nodeLocation(p ?? d.body ?? d.documentElement))
      : null,
    globals,
  };
}

/** Records what a caller can observe of one Window's construction and load. */
async function trace(
  implementation: Implementation,
  markup: string,
  options: Options,
  forceLive: boolean,
): Promise<Record<string, unknown>> {
  const events: string[] = [];
  const virtualConsole = new implementation.VirtualConsole();
  virtualConsole.on("jsdomError", (error: Error) =>
    events.push(`jsdomError ${error.message.split("\n")[0]}`),
  );
  const dom = new implementation.JSDOM(markup, {
    ...options,
    virtualConsole,
    ...(forceLive ? { beforeParse: () => {} } : {}),
  });
  const w = dom.window,
    d = w.document;
  const includeNodeLocations = options.includeNodeLocations === true;
  const atReturn = snapshot(dom, includeNodeLocations);
  let loaded: () => void = () => {};
  const load = new Promise<void>((resolve) => (loaded = resolve));
  d.addEventListener("readystatechange", () => events.push(`readystatechange ${d.readyState}`));
  d.addEventListener("DOMContentLoaded", () => events.push(`DOMContentLoaded ${d.readyState}`));
  w.addEventListener("load", () => {
    events.push(`load ${d.readyState}`);
    loaded();
  });
  w.addEventListener("toggle", () => events.push("toggle"), true);
  for (const node of d.querySelectorAll("img, link, iframe"))
    for (const type of ["load", "error"])
      node.addEventListener(type, () => events.push(`${node.localName} ${type}`));
  queueMicrotask(() => events.push(`microtask ${d.readyState}`));
  const later = new Promise<void>((resolve) =>
    setTimeout(() => {
      events.push(`timeout ${d.readyState}`);
      w.customElements.define(
        "x-later",
        class extends w.HTMLElement {
          connectedCallback(): void {
            events.push("x-later connected");
          }
        },
      );
      for (const id of ["h", "j"]) {
        const node = d.getElementById(id);
        if (node instanceof w.HTMLElement) node.click();
      }
      resolve();
    }, 0),
  );
  try {
    await later;
    if (d.readyState !== "complete")
      await Promise.race([load, new Promise((resolve) => setTimeout(resolve, 2000))]);
    // Two timer turns let a frame finish loading after its parent.
    for (let turn = 0; turn < 2; turn++) await new Promise((resolve) => setTimeout(resolve, 0));
    return { atReturn, events, settled: snapshot(dom, includeNodeLocations) };
  } finally {
    w.close();
  }
}

/** The trace fields where RunDOM and jsdom disagree. */
function differences(
  ours: Record<string, unknown>,
  theirs: Record<string, unknown>,
  prefix = "",
): string[] {
  return Object.keys(ours).flatMap((key) => {
    const a = ours[key],
      b = theirs[key];
    if (
      a &&
      b &&
      typeof a === "object" &&
      typeof b === "object" &&
      !Array.isArray(a) &&
      !Array.isArray(b)
    )
      return differences(
        Object.fromEntries(Object.entries(a)),
        Object.fromEntries(Object.entries(b)),
        `${prefix}${key}.`,
      );
    return JSON.stringify(a) === JSON.stringify(b) ? [] : [`${prefix}${key}`];
  });
}

const cases = [
  ...Object.entries(markups).map(([name, markup]) => [name, markup] as const),
  ...Object.entries(markups).map(
    ([name, markup]) =>
      [`${name}, then a script`, `${markup}${withScript["an HTML script"]}`] as const,
  ),
  ...Object.entries(withScript),
];

describe("Script-enabled Window construction", () => {
  for (const [optionName, options] of Object.entries(optionSets)) {
    for (const [name, markup] of cases) {
      it(`loads ${name} alike on both parser paths (${optionName})`, async () => {
        // Given: one markup and option set, constructed on the default path and on the live parser
        // When: each Window is traced from constructor return to after load
        const inactive = await trace({ JSDOM, VirtualConsole }, markup, options, false);
        const live = await trace({ JSDOM, VirtualConsole }, markup, options, true);
        // Then: nothing a caller can observe differs
        expect(inactive).toEqual(live);
      });
    }
  }
});

describe("Script-enabled Window construction from bytes", () => {
  const inputs: Record<string, Uint8Array | ArrayBuffer> = {
    "UTF-8 with a BOM": Buffer.from("\uFEFF<p id=p>caf\u00e9</p>"),
    "UTF-16LE with a BOM": Buffer.from("\uFEFF<p id=p>caf\u00e9</p>", "utf16le"),
    "a windows-1252 meta charset": Buffer.from(
      "<meta charset=windows-1252><p id=p>caf\xe9</p>",
      "latin1",
    ),
    "an ArrayBuffer": new TextEncoder().encode("<p id=p>x</p>").buffer,
  };
  for (const [name, input] of Object.entries(inputs)) {
    it(`decodes ${name} alike on both parser paths`, () => {
      // Given: byte input to a script-enabled Window, on the default path and on the live parser
      const read = (forceLive: boolean) => {
        const dom = new JSDOM(input, {
          runScripts: "dangerously",
          ...(forceLive ? { beforeParse: () => {} } : {}),
        });
        try {
          return [dom.serialize(), dom.window.document.characterSet];
        } finally {
          dom.window.close();
        }
      };
      // When/Then: the decoded document and its encoding agree
      expect(read(false)).toEqual(read(true));
    });
  }
});

/**
 * Trace fields where RunDOM differed from jsdom 31.3.0 before script-free markup left the live
 * parser, captured from that build. Every case: at constructor return RunDOM's readyState is
 * "loading" (jsdom: "interactive"), and RunDOM fires load before the first timer (jsdom: after).
 */
function knownDifferences(name: string, optionName: string): readonly (readonly string[])[] {
  const usable = optionName === "usable resources";
  const both = (field: string) => [`atReturn.${field}`, `settled.${field}`];
  // jsdom 31.3.0 attaches no declarative shadow roots.
  if (name.startsWith("a declarative shadow root"))
    return [["atReturn.readyState", "events", ...both("serialized"), ...both("shadow")]];
  if (optionName === "outside-only") return [["atReturn.readyState", "events"]];
  // jsdom 31.3.0 runs no SVG script; RunDOM runs a srcdoc document's script during construction.
  if (name === "an SVG script" || name === "a script in a raw srcdoc")
    return [["atReturn.readyState", "events", ...both("globals.__s")]];
  if (name.startsWith("an iframe with an encoded srcdoc script"))
    return [["atReturn.readyState", "events", ...both("globals.__f")]];
  if (name === "an iframe and a stylesheet link")
    return [
      usable
        ? ["atReturn.readyState", "events", "settled.globals.__f"]
        : ["atReturn.readyState", "events", ...both("globals.__f")],
    ];
  if (name === "an iframe and a stylesheet link, then a script")
    return [
      usable
        ? ["events", "settled.globals.__f"]
        : ["atReturn.readyState", "events", ...both("globals.__f")],
    ];
  // The stylesheet load races the parser-blocking script in one of the two implementations.
  if (name === "a stylesheet link, then a script" && usable) return [["events"], []];
  return [["atReturn.readyState", "events"]];
}

describe("Script-enabled Window construction against jsdom", () => {
  for (const [optionName, options] of Object.entries(optionSets)) {
    for (const [name, markup] of cases) {
      it(`differs from jsdom only where it already did for ${name} (${optionName})`, async () => {
        // Given: one markup and option set
        // When: RunDOM and jsdom are traced
        const ours = await trace({ JSDOM, VirtualConsole }, markup, options, false);
        const theirs = await trace(reference, markup, options, false);
        // Then: RunDOM differs from jsdom exactly where it did before the parser change
        expect(
          knownDifferences(name, optionName).map((fields) => fields.toSorted()),
        ).toContainEqual(differences(ours, theirs).toSorted());
      });
    }
  }
});

describe("Script-enabled Window repeated-markup cache", () => {
  it("stays bounded across many distinct repeated markups", () => {
    // Given: a fresh process building Vitest-shaped Windows, each distinct 186 KB markup twice so it is cached
    const output = execFileSync(
      process.execPath,
      [
        "--expose-gc",
        "-e",
        `
        const { JSDOM } = require(process.argv[1]);
        const options = { runScripts: "dangerously", pretendToBeVisual: true, url: "http://localhost:3000/" };
        let rows = "";
        for (let i = 0; i < 4000; i++) rows += '<li class="item" data-index="' + i + '">row' + i + "</li>";
        const heap = () => (global.gc(), global.gc(), process.memoryUsage().heapUsed);
        function build(from, to) {
          for (let k = from; k < to; k++) {
            const markup = '<!doctype html><ul data-v="' + k + '">' + rows + "</ul>";
            for (let round = 0; round < 2; round++) new JSDOM(markup, options).window.close();
          }
        }
        build(0, 16);
        const before = heap();
        build(16, 64);
        process.stdout.write(String((heap() - before) / 2 ** 20));
        `,
        fileURLToPath(new URL("../dist/jsdom.cjs", import.meta.url)),
      ],
      { timeout: 60000, encoding: "utf8" },
    );
    // When: 48 more distinct markups pass through the cache
    // Then: the heap does not keep them; their markup alone would be about 9 MB
    expect(Number(output)).toBeLessThan(4);
  }, 60_000);
});
