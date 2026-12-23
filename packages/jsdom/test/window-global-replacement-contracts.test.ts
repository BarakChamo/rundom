// Test setups replace window globals (`global.MessageChannel = …`) and test environments close windows with responses still unread; neither may throw.
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { JSDOM } from "@run-dom/jsdom";

const entry = fileURLToPath(new URL("../dist/jsdom.cjs", import.meta.url));

describe("Window interface globals", () => {
  it("should take an assigned value for every interface object, as jsdom's writable data properties do", () => {
    // Given: a window and a replacement value
    const { window } = new JSDOM("", { url: "http://localhost/" });
    const replacement = function Replacement() {};
    // Infinity and NaN are read-only values of the language, not interface objects.
    const names = Object.getOwnPropertyNames(window).filter(
      (name) => /^[A-Z]/.test(name) && name !== "Infinity" && name !== "NaN",
    );

    // When: each interface global is assigned
    const refused = names.filter((name) => {
      if (!Reflect.set(window, name, replacement)) return true;
      return Reflect.get(window, name) !== replacement;
    });

    // Then: every one of them now reads back the replacement
    expect(names.length).toBeGreaterThan(300);
    expect(refused).toEqual([]);
  });

  it("should keep a replaced interface global configurable, writable and non-enumerable", () => {
    // Given: a window whose MessageChannel is created on first read
    const { window } = new JSDOM("", { url: "http://localhost/" });
    const replacement = class MessageChannel {};

    // When: a setup file replaces it
    Reflect.set(window, "MessageChannel", replacement);

    // Then: it is an ordinary data property
    expect(Object.getOwnPropertyDescriptor(window, "MessageChannel")).toEqual({
      value: replacement,
      writable: true,
      enumerable: false,
      configurable: true,
    });
  });
});

describe("Window.close", () => {
  it("should close without an uncaught error while a data: fetch response is unread", () => {
    // Given: a process that fetched a data: URL through the window and never read the body
    const script = `
      const { JSDOM } = require(${JSON.stringify(entry)});
      process.on("uncaughtException", (error) => { console.log("uncaught: " + error.message); });
      (async () => {
        const { window } = new JSDOM("", { url: "http://localhost/", exposeFetch: true });
        const response = await window.fetch("data:text/plain,hello");
        // When: the window closes
        window.close();
        await new Promise((resolve) => setTimeout(resolve, 20));
        console.log("closed with status " + response.status);
      })();
    `;

    // Then: nothing is thrown from the abort
    expect(execFileSync(process.execPath, ["-e", script], { encoding: "utf8" }).trim()).toBe(
      "closed with status 200",
    );
  });
});
