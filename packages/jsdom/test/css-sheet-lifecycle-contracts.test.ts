// Checks stylesheets that move, are shared, or change under a retained computed style, against jsdom.
import { createRequire } from "node:module";
import { afterEach, describe, expect, it } from "vitest";
import { JSDOM } from "@run-dom/jsdom";
const require = createRequire(import.meta.url);
const reference: { JSDOM: typeof JSDOM } = require("jsdom");

describe.each([
  { name: "RunDOM", Constructor: JSDOM },
  { name: "jsdom", Constructor: reference.JSDOM },
])("$name stylesheet lifecycle", ({ Constructor }) => {
  type Window = InstanceType<typeof JSDOM>["window"];
  let w: Window;
  function open(markup = "") {
    w = new Constructor(markup).window;
    return w.document;
  }
  afterEach(() => w.close());

  function element(document: Window["document"], selector: string) {
    const found = document.querySelector(selector);
    if (!found) throw new Error(`Expected ${selector}`);
    return found;
  }
  function addStyle(document: Window["document"], text: string) {
    const style = document.createElement("style");
    if (!(style instanceof w.HTMLStyleElement)) throw new Error("Expected a style element");
    style.textContent = text;
    document.head!.append(style);
    return style;
  }

  it("treats adoptedStyleSheets as one observable array", () => {
    // Given: two constructed sheets assigned from an iterable.
    const document = open();
    const [first, second] = [new w.CSSStyleSheet(), new w.CSSStyleSheet()];
    const array = document.adoptedStyleSheets;
    document.adoptedStyleSheets = new Set([first, second]);
    // When/Then: indexed operations act on the same array.
    expect(document.adoptedStyleSheets).toBe(array);
    expect(Reflect.deleteProperty(array, "0")).toBe(false);
    expect(Reflect.deleteProperty(array, "1")).toBe(true);
    Object.defineProperty(array, "0", { value: second });
    expect([...array]).toEqual([second]);
    expect(Object.getOwnPropertyDescriptor(array, "0")).toEqual({
      value: second,
      writable: true,
      enumerable: true,
      configurable: true,
    });
    // And: definitions an item cannot have are refused.
    expect(Reflect.defineProperty(array, "0", { writable: false })).toBe(false);
    expect(Reflect.defineProperty(array, "0", { get: () => first })).toBe(false);
    expect(Reflect.set(array, "length", 2)).toBe(false);
    expect(() => {
      array.length = -1;
    }).toThrow("Invalid array length");
  });

  it("keeps the sheets adopted before a refused one", () => {
    // Given: one adopted sheet, and a style element's sheet, which cannot be adopted.
    const document = open();
    const sheet = new w.CSSStyleSheet();
    const owned = addStyle(document, "").sheet!;
    document.adoptedStyleSheets = [sheet];
    // When/Then: a value of the wrong type changes nothing.
    expect(() => {
      document.adoptedStyleSheets = [Object.create(null)];
    }).toThrow();
    expect([...document.adoptedStyleSheets]).toEqual([sheet]);
    // And: a refused sheet stops the assignment where it is.
    expect(() => {
      document.adoptedStyleSheets = [sheet, owned, sheet];
    }).toThrow(w.DOMException);
    expect(document.adoptedStyleSheets.length).toBe(1);
  });

  it("serves the sheet of a style element moved into a frame", () => {
    // Given: a parsed style element.
    const document = open("<iframe></iframe>");
    const style = addStyle(document, "body { color: red }");
    expect(style.sheet).not.toBeNull();
    const frame = element(document, "iframe");
    if (!(frame instanceof w.HTMLIFrameElement)) throw new Error("Expected a frame");
    const inner = frame.contentDocument as Window["document"];
    const view = frame.contentWindow as Window;
    // When: it moves to the frame's document.
    inner.head!.append(style);
    const computed = view.getComputedStyle(inner.body!);
    expect(computed.color).toBe("rgb(255, 0, 0)");
    // Then: edits through its own handle reach that document.
    style.sheet!.insertRule("body { color: green }", 1);
    expect(computed.color).toBe("rgb(0, 128, 0)");
  });

  it("matches a media rule only while its sheet has a connected owner", () => {
    // Given: the same rule in a shadow tree and in a constructed sheet.
    const document = open("<div></div>");
    const host = element(document, "div");
    const text = "@media all { b { color: red } }";
    const root = host.attachShadow({ mode: "closed" });
    root.innerHTML = `<style>${text}</style>`;
    const attached = root.styleSheets[0]!.cssRules[0]!;
    const sheet = new w.CSSStyleSheet();
    sheet.replaceSync(text);
    // When/Then
    expect(attached).toHaveProperty("matches", true);
    expect(sheet.cssRules[0]).toHaveProperty("matches", false);
    host.remove();
    expect(attached).toHaveProperty("matches", false);
  });

  it("inherits into a nested pseudo-element from the pseudo-element around it", () => {
    // Given: only ::after has a color of its own.
    const document = open(
      "<style>p { color: blue } p::after { color: purple } p::before::marker { color: red }</style><p></p>",
    );
    const target = element(document, "p");
    // When/Then
    expect(w.getComputedStyle(target, "::after::marker").color).toBe("rgb(128, 0, 128)");
    expect(w.getComputedStyle(target, "::before::marker").color).toBe("rgb(255, 0, 0)");
  });

  it("follows an edit to a rule equal to one an earlier element used", () => {
    // Given: an element styled by a sheet that is then replaced by an equal one.
    const document = open();
    function styled() {
      const style = addStyle(document, ".target { color: red }");
      const target = document.createElement("div");
      target.className = "target";
      document.body!.append(target);
      const { sheet } = style;
      const computed = w.getComputedStyle(target);
      expect(computed.color).toBe("rgb(255, 0, 0)");
      return { style, target, sheet: sheet!, computed };
    }
    const earlier = styled();
    earlier.target.remove();
    earlier.style.remove();
    const { sheet, computed } = styled();
    // When: the new sheet's rule changes.
    const rule = sheet.cssRules[0];
    if (!(rule instanceof w.CSSStyleRule)) throw new Error("Expected a style rule");
    rule.style.color = "green";
    // Then: the retained computed style follows it.
    expect(computed.color).toBe("rgb(0, 128, 0)");
  });

  const angle = `<style>@property --angle { syntax: "<angle>"; inherits: false; initial-value: 7deg }</style>`;
  function shadowHost(document: Window["document"], markup: string) {
    const host = document.createElement("div");
    const shadow = host.attachShadow({ mode: "open" });
    shadow.innerHTML = markup;
    return { host, shadow };
  }

  it("registers @property from a shadow tree in the document it moves to", () => {
    // Given: a page and a frame that both read an unregistered property.
    const document = open("<iframe></iframe>");
    const frame = (element(document, "iframe") as InstanceType<Window["HTMLIFrameElement"]>)
      .contentWindow as Window;
    const read = () =>
      [w, frame].map((view) =>
        view.getComputedStyle(view.document.body!).getPropertyValue("--angle"),
      );
    const { host, shadow } = shadowHost(document, angle);
    expect(read()).toEqual(["", ""]);
    // When/Then: the registration follows the host back and forth, and when adopted while detached.
    document.body!.append(host);
    expect(read()).toEqual(["7deg", ""]);
    frame.document.body!.append(host);
    expect(read()).toEqual(["", "7deg"]);
    document.body!.append(host);
    expect(read()).toEqual(["7deg", ""]);
    host.remove();
    frame.document.adoptNode(host);
    expect(read()).toEqual(["", ""]);
    frame.document.body!.append(host);
    expect(read()).toEqual(["", "7deg"]);
    // And: a later edit of the moved sheet applies there.
    shadow.querySelector("style")!.textContent = "";
    expect(read()).toEqual(["", ""]);
  });

  it("gives a style in a shadow tree a new sheet when its host moves", () => {
    // Given: nested shadow trees whose sheets a script edited.
    const document = open("<section></section>");
    const { host, shadow } = shadowHost(document, "<style>p { color: red }</style><p></p>");
    const inner = shadowHost(document, "<style>b {}</style>");
    shadow.append(inner.host);
    document.body!.append(host);
    const [style, innerStyle] = [shadow, inner.shadow].map(
      (root) => root.querySelector("style") as InstanceType<Window["HTMLStyleElement"]>,
    );
    if (!style || !innerStyle) throw new Error("Expected both styles");
    const target = shadow.querySelector("p")!;
    const sheets = () => [style.sheet, innerStyle.sheet];
    const first = sheets();
    first[0]!.insertRule("p { color: blue }", 1);
    expect(w.getComputedStyle(target).color).toBe("rgb(0, 0, 255)");
    // When: the host moves within the document.
    element(document, "section").append(host);
    // Then: both sheets are new and the edit is gone.
    const second = sheets();
    expect([second[0] === first[0], second[1] === first[1]]).toEqual([false, false]);
    expect([first[0]!.ownerNode, second[0]!.ownerNode]).toEqual([null, style]);
    expect([...shadow.styleSheets]).toEqual([second[0]]);
    expect(w.getComputedStyle(target).color).toBe("rgb(255, 0, 0)");
    // When/Then: an ancestor's removal and return do the same.
    element(document, "section").remove();
    expect([...sheets(), shadow.styleSheets.length]).toEqual([null, null, 0]);
    document.body!.append(host);
    expect(sheets().map((sheet, index) => sheet === second[index])).toEqual([false, false]);
    expect(shadow.styleSheets.length).toBe(1);
  });
});
