// Runs the same focus and related-target sequences on RunDOM and the installed jsdom, so the refocus shortcut, the internal display check and related-target retargeting stay observably identical.
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { JSDOM } from "@run-dom/jsdom";

const require = createRequire(import.meta.url);
const reference: { JSDOM: typeof JSDOM } = require("jsdom");

type Window = JSDOM["window"];

const byId = (window: Window, id: string) => {
  const element = window.document.getElementById(id);
  if (!element) throw new Error(`The scene must have #${id}`);
  return element as InstanceType<Window["HTMLElement"]>;
};

const name = (value: unknown): string => {
  if (value === null || value === undefined) return String(value);
  const id = Reflect.get(value, "id");
  if (typeof id === "string" && id) return id;
  return String(Reflect.get(value, "nodeName") ?? "window");
};

/** Records every focus event as `type@listener:target>related`, for each listener on its path. */
function recordFocus(window: Window, ids: readonly string[]): string[] {
  const log: string[] = [];
  const types = ["focus", "blur", "focusin", "focusout", "mouseover", "mouseout"];
  for (const target of [window, window.document, ...ids.map((id) => byId(window, id))])
    for (const type of types)
      target.addEventListener(type, (event) => {
        const related: unknown = Reflect.get(event, "relatedTarget");
        log.push(`${type}@${name(target)}:${name(event.target)}>${name(related)}`);
      });
  return log;
}

describe("HTMLElement.focus", () => {
  it("should call a replaced getComputedStyle as often as jsdom across focus, blur and fixup", async () => {
    // Given: a page whose getComputedStyle was replaced by a counting wrapper
    const count = async (Implementation: typeof JSDOM) => {
      const { window } = new Implementation(
        `<!doctype html><div id=w><input id=a><button id=b>b</button></div>`,
      );
      try {
        let calls = 0;
        const native = window.getComputedStyle;
        window.getComputedStyle = function (...args: Parameters<typeof native>) {
          calls++;
          return Reflect.apply(native, this, args);
        };
        const counts: Record<string, number> = {};
        const a = byId(window, "a");
        // When: focus, refocus, blur, click and an attribute change while focused run
        a.focus();
        a.focus();
        counts.focus = calls;
        a.blur();
        counts.blur = calls;
        byId(window, "b").click();
        counts.click = calls;
        a.focus();
        a.setAttribute("data-x", "1");
        byId(window, "w").setAttribute("data-y", "1");
        await new Promise((resolve) => setTimeout(resolve, 20));
        counts.fixup = calls;
        // Then: the counts match jsdom, which reads display internally
        return { counts, active: name(window.document.activeElement) };
      } finally {
        window.close();
      }
    };
    expect(await count(JSDOM)).toEqual(await count(reference.JSDOM));
  });

  it("should match jsdom when refocusing the focused element or a document element that lost focusability", () => {
    // Given: a focusable input and a document element with a tabindex
    const run = (Implementation: typeof JSDOM) => {
      const { window } = new Implementation(`<!doctype html><html id=root tabindex=0><input id=a>`);
      try {
        const log = recordFocus(window, ["root", "a"]);
        const root = byId(window, "root");
        const a = byId(window, "a");
        // When: each element is focused twice, and the document element is refocused without its tabindex
        a.focus();
        a.focus();
        log.push(`active:${name(window.document.activeElement)}`);
        root.focus();
        root.focus();
        log.push(`active:${name(window.document.activeElement)}`);
        root.removeAttribute("tabindex");
        root.focus();
        log.push(`active:${name(window.document.activeElement)}`);
        a.focus();
        a.setAttribute("disabled", "");
        a.focus();
        log.push(`active:${name(window.document.activeElement)}`);
        // Then: events and the active element match jsdom
        return log;
      } finally {
        window.close();
      }
    };
    expect(run(JSDOM)).toEqual(run(reference.JSDOM));
  });
});

describe("EventTarget.dispatchEvent related targets", () => {
  it("should retarget related targets like jsdom inside and outside shadow trees", () => {
    // Given: light inputs and an input inside an open shadow tree
    const run = (Implementation: typeof JSDOM) => {
      const { window } = new Implementation(
        `<!doctype html><div id=outer><input id=a><div id=host></div><input id=b></div>`,
      );
      try {
        const host = byId(window, "host");
        const root = host.attachShadow({ mode: "open" });
        root.innerHTML = `<span id=wrap><input id=inner></span>`;
        const inner = root.getElementById("inner");
        if (!inner) throw new Error("The shadow tree must have #inner");
        const log = recordFocus(window, ["outer", "a", "host", "b"]);
        for (const type of ["focus", "blur", "focusin", "focusout", "mouseover", "mouseout"])
          for (const target of [root, inner])
            target.addEventListener(type, (event) => {
              const related: unknown = Reflect.get(event, "relatedTarget");
              log.push(`${type}@${name(target)}:${name(event.target)}>${name(related)}`);
            });
        // When: focus moves between light and shadow inputs, and mouse events carry related targets across the boundary
        byId(window, "a").focus();
        if (inner instanceof window.HTMLElement) inner.focus();
        byId(window, "b").focus();
        byId(window, "a").focus();
        type Target = InstanceType<Window["Element"]>;
        const over = (target: Target, related: Target) => {
          target.dispatchEvent(
            new window.MouseEvent("mouseover", {
              bubbles: true,
              composed: true,
              relatedTarget: related,
            }),
          );
          related.dispatchEvent(
            new window.MouseEvent("mouseout", {
              bubbles: true,
              composed: true,
              relatedTarget: target,
            }),
          );
        };
        over(byId(window, "b"), inner);
        over(inner, byId(window, "a"));
        over(byId(window, "a"), byId(window, "b"));
        // Then: every listener sees the same target and related target as in jsdom
        return log;
      } finally {
        window.close();
      }
    };
    expect(run(JSDOM)).toEqual(run(reference.JSDOM));
  });
});
