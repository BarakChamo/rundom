// Checks media queries, frame viewports and color schemes against jsdom, and when changes are reported.
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { createWindow } from "@run-dom/dom";
import { JSDOM } from "@run-dom/jsdom";

const require = createRequire(import.meta.url);
const reference: { JSDOM: typeof JSDOM } = require("jsdom");

type Window = JSDOM["window"];
const providers = [
  ["RunDOM", JSDOM],
  ["jsdom", reference.JSDOM],
] as const;

function required<T>(value: T | null | undefined): T {
  if (value === null || value === undefined) throw new Error("Expected a value");
  return value;
}

function addFrame(window: Window, attributes: Record<string, string>) {
  const frame = window.document.createElement("iframe");
  for (const [name, value] of Object.entries(attributes)) frame.setAttribute(name, value);
  if (!(frame instanceof window.HTMLIFrameElement)) throw new Error("Expected an iframe");
  required(window.document.body).append(frame);
  return { frame, inner: required(frame.contentWindow) as Window };
}

const nextFrame = (window: Window) =>
  new Promise<void>((resolve) => required(window.requestAnimationFrame)(() => resolve()));

describe.each(providers)("matchMedia in %s", (_name, Implementation) => {
  const open = (markup: string) => new Implementation(markup, { pretendToBeVisual: true }).window;

  it("answers from its own viewport, whatever script assigned to innerWidth", () => {
    // Given: a Window whose innerWidth was replaced, as a polyfill would
    const window = open("<style>@media (min-width: 600px) { p { color: red } }</style><p>");
    try {
      window.innerWidth = 320;
      // When: a query and a stylesheet test the viewport
      const list = window.matchMedia("(min-width:600px)");
      const paragraph = required(window.document.querySelector("p"));
      // Then: both still see 1024 pixels
      expect([list.matches, list.media]).toEqual([true, "(min-width: 600px)"]);
      expect(window.getComputedStyle(paragraph).color).toBe("rgb(255, 0, 0)");
    } finally {
      window.close();
    }
  });

  it.each([
    ["(orientation: landscape)", true],
    ["(resolution: 96dpi)", true],
    ["(prefers-color-scheme: light)", true],
    ["(prefers-reduced-motion: reduce)", false],
    ["not print", true],
    ["(unknown: 1) or (width > 900px)", true],
    ["(width: calc(100vw - 0px))", true],
    ["broken), (min-width: 1px", true],
    ["", true],
  ])("evaluates %s", (query, expected) => {
    // Given: the default viewport
    const window = open("");
    try {
      // When: the query is evaluated
      // Then: it answers as a light 1024 by 768 screen
      expect(window.matchMedia(query).matches).toBe(expected);
    } finally {
      window.close();
    }
  });

  it.each<[string, Record<string, string>, [number, number]]>([
    ["defaults", {}, [300, 150]],
    ["dimension attributes", { width: "200", height: "40.6" }, [200, 41]],
    ["attributes under declarations", { width: "200", style: "width: 90px" }, [90, 150]],
    [
      "reverted declarations",
      { width: "44", height: "33", style: "width: revert; height: revert-layer" },
      [300, 33],
    ],
    [
      "a border box",
      { style: "box-sizing: border-box; width: 100px; padding: 5px; border: 2px solid" },
      [86, 150],
    ],
    ["limits", { width: "500", style: "max-width: 120px; min-height: 200px" }, [120, 200]],
    ["percentages", { width: "50%" }, [300, 150]],
    ["a hidden frame", { width: "200", style: "display: none" }, [0, 0]],
  ])("sizes a frame's viewport from %s", (_case, attributes, expected) => {
    // Given: an iframe with the attributes
    const window = open("<body>");
    try {
      const { inner } = addFrame(window, attributes);
      // When: its Window reads the viewport
      // Then: it is the content box of the iframe
      expect([inner.innerWidth, inner.innerHeight]).toEqual(expected);
      expect(inner.matchMedia(`(width: ${expected[0]}px)`).matches).toBe(true);
    } finally {
      window.close();
    }
  });

  it("restyles nested frames when an outer frame is resized", () => {
    // Given: a frame inside a frame, sized in viewport units, with a media rule
    const window = open("<body>");
    try {
      const outer = addFrame(window, { width: "200" });
      const { inner } = addFrame(outer.inner, { style: "width: 50vw; border: 0" });
      required(inner.document.head).innerHTML =
        "<style>p { margin: 10vw; color: red } @media (width: 100px) { p { color: green } }</style>";
      const paragraph = inner.document.createElement("p");
      required(inner.document.body).append(paragraph);
      const style = inner.getComputedStyle(paragraph);
      const read = () => [inner.innerWidth, style.getPropertyValue("margin-left"), style.color];
      const before = read();
      // When: only the outermost iframe element changes
      outer.frame.width = "300";
      // Then: the innermost document follows
      expect([before, read()]).toEqual([
        [100, "10px", "rgb(0, 128, 0)"],
        [150, "15px", "rgb(255, 0, 0)"],
      ]);
    } finally {
      window.close();
    }
  });

  it("reports resizes, then query changes, then animation frames", async () => {
    // Given: listeners on a frame that is about to shrink twice
    const window = open("<body>");
    try {
      const { frame, inner } = addFrame(window, { width: "200" });
      const list = inner.matchMedia("(max-width: 150px)");
      const log: string[] = [];
      inner.onresize = () => log.push(`resize ${inner.innerWidth}`);
      list.onchange = () => log.push(`change ${list.matches}`);
      frame.width = "150";
      frame.width = "100";
      // When: the next rendering step runs
      const synchronous = [...log];
      await new Promise<void>((resolve) =>
        required(window.requestAnimationFrame)(() => {
          log.push("frame");
          resolve();
        }),
      );
      // Then: each event is reported once, in rendering order
      expect(synchronous).toEqual([]);
      expect(log).toEqual(["resize 100", "change true", "frame"]);
    } finally {
      window.close();
    }
  });

  it("follows the page's color scheme metadata", async () => {
    // Given: a page and a frame observing the color scheme
    const window = open(
      "<style>p { color: canvastext } i { color-scheme: light; color: canvastext }</style><p></p><i></i>",
    );
    try {
      const { inner } = addFrame(window, {});
      const lists = [window, inner].map((view) => view.matchMedia("(prefers-color-scheme: dark)"));
      let changes = 0;
      for (const list of lists) list.addEventListener("change", () => changes++);
      const color = (selector: string) =>
        window.getComputedStyle(required(window.document.querySelector(selector))).color;
      const light = [color("p"), color("i"), ...lists.map(({ matches }) => matches)];
      // When: a meta element declares a dark page
      const meta = window.document.createElement("meta");
      meta.setAttribute("name", "color-scheme");
      meta.setAttribute("content", "dark");
      required(window.document.head).append(meta);
      const dark = [color("p"), color("i"), ...lists.map(({ matches }) => matches)];
      await nextFrame(window);
      // Then: colors, queries and the frame follow it, and an element's own scheme still wins
      expect(light).toEqual(["rgb(0, 0, 0)", "rgb(0, 0, 0)", false, false]);
      expect(dark).toEqual(["rgb(255, 255, 255)", "rgb(0, 0, 0)", true, true]);
      expect(changes).toBe(2);
      meta.remove();
      expect([color("p"), ...lists.map(({ matches }) => matches)]).toEqual([
        "rgb(0, 0, 0)",
        false,
        false,
      ]);
    } finally {
      window.close();
    }
  });

  it("empties the viewport of a closed Window", () => {
    // Given: a Window with a list
    const window = open("");
    const list = window.matchMedia("(min-width: 1px)");
    // When: the Window closes
    window.close();
    // Then: nothing has a size
    expect([window.innerWidth, window.outerWidth, list.matches]).toEqual([0, 0, false]);
  });
});

describe("matchMedia in an engine Window", () => {
  it("follows an assigned viewport and reports it on resize", () => {
    // Given: a Window created without the jsdom facade
    const { window } = createWindow("");
    try {
      const list = window.matchMedia("(max-width: 500px)");
      let changes = 0;
      list.addListener(() => changes++);
      // When: a test resizes it
      window.innerWidth = 400;
      window.dispatchEvent(new window.Event("resize"));
      // Then: the list matches and reports the change once
      expect([list.matches, changes]).toEqual([true, 1]);
    } finally {
      window.close();
    }
  });
});
