// Pins which RunDOM artifacts and heavy Node built-ins a component test file's start-up loads.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const entry = fileURLToPath(new URL("../dist/jsdom.cjs", import.meta.url));

/** Runs the start-up of a typical test file in a fresh process and reports the loads after each phase. */
function startupLoads(): Record<string, { artifacts: string[]; builtins: string[] }> {
  const output = execFileSync(
    process.execPath,
    [
      "--input-type=commonjs",
      "-e",
      `
      const { basename } = require("node:path");
      const heavy = ["assert", "fs/promises", "stream/web"];
      const loads = {};
      const record = (phase) => {
        loads[phase] = {
          artifacts: Object.keys(require.cache)
            .filter((path) => /[\\\\/]packages[\\\\/](dom|jsdom)[\\\\/]dist[\\\\/]/.test(path))
            .map((path) => basename(path)),
          builtins: heavy.filter((name) => process.moduleLoadList.includes("NativeModule " + name)),
        };
      };
      const { JSDOM } = require(${JSON.stringify(entry)});
      record("require");
      const { window } = new JSDOM(
        '<!doctype html><style>.a { color: red }</style><div class="a" id="x"></div>',
      );
      record("create");
      for (const key of Object.getOwnPropertyNames(window)) {
        try { void window[key]; } catch {}
      }
      record("globals");
      const target = window.document.getElementById("x");
      void window.getComputedStyle(target).color;
      target.style.color = "blue";
      window.document.querySelector("div.a");
      target.matches(".a");
      record("style");
      window.close();
      process.stdout.write(JSON.stringify(loads));
      `,
    ],
    { encoding: "utf8", timeout: 30000 },
  );
  return JSON.parse(output) as Record<string, { artifacts: string[]; builtins: string[] }>;
}

describe("RunDOM start-up loading", () => {
  it("loads only the facade, the Window and the CSS runtime until globals and styles are used", () => {
    // Given: a fresh process running what a component test file does at start
    // When: the facade is required, a Window is created, its globals are read and styles are used
    const loads = startupLoads();
    // Then: each phase loads only the artifacts it needs
    const base = ["jsdom.cjs", "jsdom-implementation.cjs", "window.cjs", "code-cache.cjs"];
    const runtime = [...base, "css-runtime.cjs"];
    expect(loads.require!.artifacts).toEqual(base);
    expect(loads.create!.artifacts).toEqual(runtime);
    // Reading globals publishes CSS interface objects lazily, so no CSS table or wrapper loads.
    expect(loads.globals!.artifacts).toEqual(runtime);
    expect(loads.style!.artifacts).toEqual([...runtime, "css-property-names.cjs"]);
  });

  it("parses an Emotion-shaped stylesheet and reads computed styles without the reference engine", () => {
    // Given: a fresh process with a Material UI rule (pseudo-class, media query, rem, font
    // family list, border-radius and transition) in a <style> element
    const sheet =
      '.css-1x2y3z{display:flex;align-items:center;padding:8px 16px;color:rgba(0, 0, 0, 0.87);font-family:"Roboto","Helvetica","Arial",sans-serif;font-size:0.875rem;letter-spacing:0.02857em;border-radius:4px;transition:background-color 250ms cubic-bezier(0.4, 0, 0.2, 1) 0ms,box-shadow 250ms cubic-bezier(0.4, 0, 0.2, 1) 0ms}.css-1x2y3z:hover{background-color:rgba(25, 118, 210, 0.04)}.css-1x2y3z::before{content:""}@media (min-width:600px){.css-1x2y3z{padding:6px 8px}}';
    const output = execFileSync(
      process.execPath,
      [
        "--input-type=commonjs",
        "-e",
        `
        const { basename } = require("node:path");
        const { JSDOM } = require(${JSON.stringify(entry)});
        const { window } = new JSDOM('<div class="css-1x2y3z" id="x"></div>');
        const style = window.document.createElement("style");
        style.textContent = ${JSON.stringify(sheet)};
        window.document.head.append(style);
        const rules = style.sheet.cssRules.length;
        // When: the first computed style and its shorthands are read
        const computed = window.getComputedStyle(window.document.getElementById("x"));
        const values = [computed.display, computed.fontSize, computed.fontFamily, computed.borderRadius];
        void computed.transition;
        const artifacts = Object.keys(require.cache).map((path) => basename(path));
        process.stdout.write(JSON.stringify({ rules, values, artifacts }));
        `,
      ],
      { encoding: "utf8", timeout: 30000 },
    );
    const { rules, values, artifacts } = JSON.parse(output) as {
      rules: number;
      values: string[];
      artifacts: string[];
    };
    // Then: the values are jsdom's and the sheet's were computed without the reference engine
    expect(rules).toBe(4);
    expect(values).toEqual(["flex", "14px", "Roboto, Helvetica, Arial, sans-serif", "4px"]);
    expect(artifacts).not.toContain("css-reference.cjs");
  });

  it("reads display and color under an Emotion-shaped sheet without cssstyle's parser", () => {
    // Given: a fresh process that counts lexer forks and cssstyle parser loads in the CSS runtime
    const sheet =
      '.css-1x2y3z{display:flex;align-items:center;padding:8px 16px;color:rgba(0, 0, 0, 0.87);font-family:"Roboto","Helvetica","Arial",sans-serif;font-size:0.875rem;letter-spacing:0.02857em;border-radius:4px;transition:background-color 250ms cubic-bezier(0.4, 0, 0.2, 1) 0ms}.css-1x2y3z:hover{background-color:rgba(25, 118, 210, 0.04)}@media (min-width:600px){.css-1x2y3z{padding:6px 8px}}';
    const runtime = fileURLToPath(new URL("../../dom/dist/css-runtime.cjs", import.meta.url));
    const output = execFileSync(
      process.execPath,
      [
        "--input-type=commonjs",
        "-e",
        `
        const runtime = require(${JSON.stringify(runtime)});
        const counts = { forks: 0, parsers: 0 };
        const tree = runtime.cssTree;
        const fork = tree.fork;
        tree.fork = function (...args) { counts.forks++; return fork.apply(this, args); };
        const parser = Object.getOwnPropertyDescriptor(runtime, "cssValueParser");
        Object.defineProperty(runtime, "cssValueParser", {
          get() { counts.parsers++; return parser.get.call(this); },
        });
        const { JSDOM } = require(${JSON.stringify(entry)});
        const { window } = new JSDOM('<div class="css-1x2y3z" id="x"></div>');
        const style = window.document.createElement("style");
        style.textContent = ${JSON.stringify(sheet)};
        window.document.head.append(style);
        // When: the first computed display and color are read
        const computed = window.getComputedStyle(window.document.getElementById("x"));
        const values = [computed.display, computed.color];
        process.stdout.write(JSON.stringify({ values, counts }));
        `,
      ],
      { encoding: "utf8", timeout: 30000 },
    );
    const { values, counts } = JSON.parse(output) as {
      values: string[];
      counts: { forks: number; parsers: number };
    };
    // Then: the values are jsdom's and cssstyle never forked its lexer or loaded its parser API
    expect(values).toEqual(["flex", "rgba(0, 0, 0, 0.87)"]);
    expect(counts).toEqual({ forks: 0, parsers: 0 });
  });

  it("computes Emotion and Material UI output for test-tool reads without the reference engine", () => {
    // Given: a fresh process per checked-in Emotion and Material UI sheet, one element per class
    const longhands = [
      ...["display", "visibility", "opacity", "pointer-events", "color", "background-color"],
      ...["cursor", "position", "font-size", "font-weight", "text-transform", "box-shadow"],
      ...["text-align-all", "white-space-collapse", "text-decoration-line", "vertical-align"],
      ...["flex-grow", "flex-basis", "row-gap", "justify-items", "overflow-x", "content"],
    ];
    for (const name of ["emotion", "mui"]) {
      const fixture = fileURLToPath(new URL(`./fixtures/css-in-js/${name}.css`, import.meta.url));
      const output = execFileSync(
        process.execPath,
        [
          "--input-type=commonjs",
          "-e",
          `
          const { basename } = require("node:path");
          const css = require("node:fs").readFileSync(${JSON.stringify(fixture)}, "utf8");
          const { JSDOM } = require(${JSON.stringify(entry)});
          const classes = new Set([...css.matchAll(/\\.([\\w-]+)/g)].map((match) => match[1]));
          const { window } = new JSDOM(
            "<style>" + css + "</style>" +
              [...classes].map((name) => '<div class="' + name + '"><span>x</span></div>').join(""),
          );
          // When: every listed longhand of every element is read
          let reads = 0;
          for (const element of window.document.querySelectorAll("body *")) {
            const style = window.getComputedStyle(element);
            for (const name of ${JSON.stringify(longhands)}) if (style.getPropertyValue(name)) reads++;
          }
          const artifacts = Object.keys(require.cache).map((path) => basename(path));
          process.stdout.write(JSON.stringify({ reads, artifacts }));
          `,
        ],
        { encoding: "utf8", timeout: 30000 },
      );
      const { reads, artifacts } = JSON.parse(output) as { reads: number; artifacts: string[] };
      // Then: values were read and the reference engine artifact was never loaded
      expect(reads, name).toBeGreaterThan(200);
      expect(artifacts, name).not.toContain("css-reference.cjs");
    }
  });

  it("computes a toast sheet and easing lists without the reference engine, and serializes overlay writes", () => {
    // Given: a fresh process with a sonner-shaped sheet (keyframes, discrete media conjunctions),
    // Material UI easing beside var() colors, and the inline writes of modals and toggle groups
    const sheet =
      ":root{--c:rgb(1, 2, 3)}[data-sonner-toast]{opacity:0;transition:transform .4s,opacity .4s;color:var(--c)}@keyframes swipe-out{from{transform:translateY(var(--y));opacity:1}to{transform:translateY(100%);opacity:0}}@media (hover:none) and (pointer:coarse){[data-sonner-toast]{left:0}}@media (prefers-reduced-motion){[data-sonner-toast]{transition:none}}@media (hover){[data-sonner-toast]{right:0}}.b{transition-timing-function:cubic-bezier(0.4, 0, 0.2, 1);color:var(--c);font-style:inherit}";
    const output = execFileSync(
      process.execPath,
      [
        "--input-type=commonjs",
        "-e",
        `
        const { basename } = require("node:path");
        const { JSDOM } = require(${JSON.stringify(entry)});
        const { window } = new JSDOM(
          '<style>${sheet}</style><ol><li data-sonner-toast id="t"></li></ol><button class="b" id="b">x</button><div id="o"></div>',
        );
        // When: computed styles are read and overlay styles are written and serialized
        const document = window.document;
        const toast = window.getComputedStyle(document.getElementById("t"));
        const button = window.getComputedStyle(document.getElementById("b"));
        const values = [toast.color, toast.left, toast.right, button.color, button.transitionTimingFunction];
        const artifacts = Object.keys(require.cache).map((path) => basename(path));
        const overlay = document.getElementById("o").style;
        overlay.overflowX = "hidden";
        overlay.overflowY = "auto";
        overlay.transitionProperty = "opacity";
        overlay.transitionDuration = "150ms";
        overlay.outlineStyle = "none";
        values.push(overlay.cssText);
        process.stdout.write(JSON.stringify({ values, artifacts }));
        `,
      ],
      { encoding: "utf8", timeout: 30000 },
    );
    const { values, artifacts } = JSON.parse(output) as { values: string[]; artifacts: string[] };
    // Then: the values are jsdom's and the sheet's were computed without the reference engine
    expect(values).toEqual([
      "rgb(1, 2, 3)",
      "auto",
      "0px",
      "rgb(1, 2, 3)",
      "cubic-bezier(0.4, 0, 0.2, 1)",
      "overflow: hidden auto; transition-property: opacity; transition-duration: 150ms; outline-style: none;",
    ]);
    expect(artifacts).not.toContain("css-reference.cjs");
  });

  it("defers node:assert, node:fs/promises and node:stream/web past Window creation", () => {
    // Given: a fresh process running what a component test file does at start
    // When: the facade is required and a Window with a stylesheet is created
    const loads = startupLoads();
    // Then: none of the three built-ins was loaded by RunDOM (Node's own fetch loads them later)
    expect(loads.require!.builtins).toEqual([]);
    expect(loads.create!.builtins).toEqual([]);
  });
});
