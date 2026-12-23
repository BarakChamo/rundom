// Pins when inserting into a script-enabled Window prepares an inline script, against the installed jsdom.
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { JSDOM } from "@run-dom/jsdom";

const require = createRequire(import.meta.url);
const reference: { JSDOM: typeof JSDOM } = require("jsdom");

const SVG_NS = "http://www.w3.org/2000/svg";
const MATHML_NS = "http://www.w3.org/1998/Math/MathML";

type Document = JSDOM["window"]["document"];
type Step = (document: Document) => void;

function body(d: Document) {
  if (!d.body) throw new Error("Expected a body");
  return d.body;
}

function templateContent(d: Document) {
  const template = d.querySelector("template"),
    window = d.defaultView;
  if (!window || !(template instanceof window.HTMLTemplateElement))
    throw new Error("Expected a template");
  return template.content;
}

/** Each case is a list of steps; the trace records the script log after every step. */
const cases: readonly (readonly [string, readonly Step[]])[] = [
  [
    "text appended to a connected empty HTML script",
    [
      (d) => body(d).append(d.createElement("script")),
      (d) => d.querySelector("script")?.append(d.createTextNode("log.push('text')")),
    ],
  ],
  [
    "textContent written on a connected empty HTML script",
    [
      (d) => body(d).append(d.createElement("script")),
      (d) => {
        const script = d.querySelector("script");
        if (script) script.textContent = "log.push('textContent')";
      },
    ],
  ],
  [
    "an element child, then text, appended to a connected empty HTML script",
    [
      (d) => body(d).append(d.createElement("script")),
      (d) => d.querySelector("script")?.append(d.createElement("b")),
      (d) => d.querySelector("script")?.append("log.push('after element')"),
    ],
  ],
  [
    "a fragment of text appended to a connected empty HTML script",
    [
      (d) => body(d).append(d.createElement("script")),
      (d) => {
        const fragment = d.createDocumentFragment();
        fragment.append("log.push('fragment')");
        d.querySelector("script")?.append(fragment);
      },
    ],
  ],
  [
    "text appended to a disconnected HTML script, which is then connected",
    [
      (d) => {
        const script = d.createElement("script");
        script.append("log.push('disconnected')");
        body(d).append(script);
      },
    ],
  ],
  [
    "text appended to a disconnected empty HTML script only",
    [(d) => d.createElement("script").append("log.push('never')")],
  ],
  [
    "more text appended to a script that already ran",
    [
      (d) => {
        const script = d.createElement("script");
        script.textContent = "log.push('first')";
        body(d).append(script);
      },
      (d) => d.querySelector("script")?.append("log.push('second')"),
    ],
  ],
  [
    "text inserted into a div holding an empty script",
    [
      (d) => {
        const div = d.createElement("div");
        div.append(d.createElement("script"));
        body(d).append(div);
      },
      (d) => {
        const script = d.querySelector("script");
        if (script) script.parentNode?.insertBefore(d.createTextNode("log.push('x')"), script);
      },
    ],
  ],
  [
    "text appended to a MathML script",
    [
      (d) => body(d).append(d.createElementNS(MATHML_NS, "script")),
      (d) => body(d).lastElementChild?.append("log.push('mathml')"),
    ],
  ],
  [
    "text appended to an empty HTML script inside template contents",
    [
      (d) => {
        body(d).innerHTML = "<template><script></script></template>";
      },
      (d) => templateContent(d).firstElementChild?.append("log.push('inert')"),
    ],
  ],
];

const svgCases: readonly (readonly [string, readonly Step[]])[] = [
  [
    "text appended to a connected empty SVG script",
    [
      (d) => {
        const svg = d.createElementNS(SVG_NS, "svg");
        svg.append(d.createElementNS(SVG_NS, "script"));
        body(d).append(svg);
      },
      (d) => d.querySelector("svg")?.firstElementChild?.append("log.push('svg')"),
    ],
  ],
  [
    "text appended to a disconnected SVG script, which is then connected",
    [
      (d) => {
        const script = d.createElementNS(SVG_NS, "script");
        script.append("log.push('svg disconnected')");
        const svg = d.createElementNS(SVG_NS, "svg");
        svg.append(script);
        body(d).append(svg);
      },
    ],
  ],
];

function trace(
  Implementation: typeof JSDOM,
  runScripts: "dangerously" | "outside-only",
  steps: readonly Step[],
): string[][] {
  const dom = new Implementation(`<!doctype html><body>`, { runScripts });
  try {
    const log: string[] = [];
    Object.assign(dom.window, { log });
    return steps.map((step) => {
      step(dom.window.document);
      return [...log];
    });
  } finally {
    dom.window.close();
  }
}

describe("Script-enabled Window insertion", () => {
  for (const runScripts of ["dangerously", "outside-only"] as const) {
    for (const [name, steps] of cases) {
      it(`matches jsdom when ${name} (runScripts: ${runScripts})`, () => {
        // Given: an empty script-enabled document and the case's insertion steps.
        // When: each step runs, recording the script log after it.
        // Then: RunDOM runs exactly the scripts jsdom runs, at the same step.
        expect(trace(JSDOM, runScripts, steps)).toEqual(trace(reference.JSDOM, runScripts, steps));
      });
    }
  }

  it("runs SVG scripts on insertion where jsdom 31.3.0 does not", () => {
    // Given: SVG script cases, which jsdom 31.3.0 never executes.
    // When: each runs with dangerous and outside-only scripting.
    const traces = svgCases.map(([name, steps]) => [
      name,
      trace(JSDOM, "dangerously", steps),
      trace(JSDOM, "outside-only", steps),
      trace(reference.JSDOM, "dangerously", steps),
    ]);
    // Then: RunDOM runs them at the insertion step only when dangerous; jsdom stays silent.
    expect(traces).toEqual([
      [svgCases[0]?.[0], [[], ["svg"]], [[], []], [[], []]],
      [svgCases[1]?.[0], [["svg disconnected"]], [[]], [[]]],
    ]);
  });
});
