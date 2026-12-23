// Pins that tough-cookie loads on first cookie use while CookieJar exports keep their identity and shape.
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const entry = fileURLToPath(new URL("../dist/jsdom.cjs", import.meta.url));
const moduleEntry = fileURLToPath(new URL("../dist/jsdom.js", import.meta.url));
const reference = createRequire(import.meta.url).resolve("jsdom");

/** Runs a CommonJS script in a fresh process with `api` bound to the given facade and returns its JSON output. */
function runFresh(facade: string, body: string): Record<string, unknown> {
  const output = execFileSync(
    process.execPath,
    [
      "--input-type=commonjs",
      "-e",
      `
      const facade = ${JSON.stringify(facade)};
      const api = require(facade);
      const toughLoaded = () => Object.keys(require.cache).some((path) => /[\\\\/]tough-cookie[\\\\/]/.test(path));
      const out = {};
      ${body}
      process.stdout.write(JSON.stringify(out));
      `,
    ],
    { encoding: "utf8", timeout: 30000 },
  );
  return JSON.parse(output) as Record<string, unknown>;
}

/** Reads the CookieJar class contract a caller can see; shared by the before- and after-use phases. */
const jarContract = `
  (() => {
    const { CookieJar, toughCookie } = api;
    class Subclass extends CookieJar {}
    const jar = new CookieJar();
    return {
      types: [typeof CookieJar, typeof toughCookie],
      name: CookieJar.name,
      length: CookieJar.length,
      statics: Object.getOwnPropertyNames(CookieJar),
      stable: api.CookieJar === CookieJar && api.toughCookie === toughCookie,
      ownInstance: jar instanceof CookieJar,
      toughInstance: jar instanceof toughCookie.CookieJar,
      subclassInstance: new Subclass() instanceof CookieJar && new Subclass() instanceof toughCookie.CookieJar,
      looseMode: jar.setCookieSync("bare", "http://a.test/") !== undefined && jar.getCookieStringSync("http://a.test/"),
    };
  })()
`;

/** Exercises every cookie-jar path a Window offers once tough-cookie is in use. */
const cookieUse = `
  const { JSDOM, CookieJar } = api;
  const before = CookieJar;
  const dom = new JSDOM("", { url: "http://a.test/" });
  dom.window.document.cookie = "a=1";
  const userJar = new CookieJar();
  const withUserJar = new JSDOM("", { url: "http://a.test/", cookieJar: userJar });
  withUserJar.window.document.cookie = "u=1";
  const external = require(require.resolve("tough-cookie", { paths: [facade] }));
  const externalJar = new external.CookieJar();
  const withExternalJar = new JSDOM("", { url: "http://a.test/", cookieJar: externalJar });
  withExternalJar.window.document.cookie = "e=1";
  out.use = {
    cookie: dom.window.document.cookie,
    defaultJar: dom.cookieJar instanceof CookieJar && dom.cookieJar === dom.cookieJar,
    defaultJarCookies: dom.cookieJar.getCookieStringSync("http://a.test/"),
    userJar: withUserJar.cookieJar === userJar && userJar.getCookieStringSync("http://a.test/"),
    externalJar: withExternalJar.cookieJar === externalJar && externalJar.getCookieStringSync("http://a.test/"),
    sameClass: api.CookieJar === before,
  };
`;

describe("JSDOM cookie jar loading", () => {
  it("loads tough-cookie only when a document first reads or writes a cookie", () => {
    // Given: a fresh process that requires the facade and creates a Window
    const result = runFresh(
      entry,
      `
      const dom = new api.JSDOM("<title>t</title>", { url: "http://a.test/" });
      out.title = dom.window.document.title;
      out.afterWindow = toughLoaded();
      // When: the document writes and reads a cookie
      dom.window.document.cookie = "a=1";
      out.cookie = dom.window.document.cookie;
      out.afterCookie = toughLoaded();
      `,
    );
    // Then: tough-cookie was not loaded until the cookie was used, and the cookie works
    expect(result).toEqual({ title: "t", afterWindow: false, cookie: "a=1", afterCookie: true });
  });

  it("keeps the export descriptors and order of the CommonJS entry without loading tough-cookie", () => {
    // Given: a fresh process that requires the facade
    // When: the exports object's own properties are inspected without reading them
    const result = runFresh(
      entry,
      `
      out.keys = Object.keys(api);
      out.descriptors = Object.getOwnPropertyNames(api).map((key) => {
        const descriptor = Object.getOwnPropertyDescriptor(api, key);
        return [key, typeof descriptor.get, typeof descriptor.value, descriptor.enumerable, descriptor.configurable];
      });
      out.loaded = toughLoaded();
      `,
    );
    // Then: the shape is the bundled module shape it has always had, and nothing was loaded
    expect(result).toEqual({
      keys: ["CookieJar", "JSDOM", "VirtualConsole", "requestInterceptor", "toughCookie"],
      descriptors: [
        ["__esModule", "undefined", "boolean", false, false],
        ["CookieJar", "function", "undefined", true, false],
        ["JSDOM", "function", "undefined", true, false],
        ["VirtualConsole", "function", "undefined", true, false],
        ["requestInterceptor", "function", "undefined", true, false],
        ["toughCookie", "function", "undefined", true, false],
      ],
      loaded: false,
    });
  });

  it("gives the same CookieJar contract as jsdom before and after the first cookie use", () => {
    // Given: a fresh process for RunDOM and for the installed jsdom
    const script = `
      out.firstUse = ${jarContract};
      ${cookieUse}
      out.afterUse = ${jarContract};
    `;
    // When: the CookieJar class is used before any Window, then every jar path is exercised
    const ours = runFresh(entry, script);
    const theirs = runFresh(reference, script);
    // Then: the class, its instances and every jar path match jsdom in both phases
    expect(ours).toEqual(theirs);
    expect(ours.use).toEqual({
      cookie: "a=1",
      defaultJar: true,
      defaultJarCookies: "a=1",
      userJar: "u=1",
      externalJar: "e=1",
      sameClass: true,
    });
  });

  it("exports the same CookieJar and toughCookie objects to import and require", () => {
    // Given: a fresh process that imports the module entry and requires the CommonJS entry
    const output = execFileSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
        import { createRequire } from "node:module";
        import api, { CookieJar, toughCookie, JSDOM } from ${JSON.stringify(moduleEntry)};
        const required = createRequire(import.meta.url)(${JSON.stringify(entry)});
        // When: both entries' exports are compared
        process.stdout.write(JSON.stringify({
          cookieJar: CookieJar === required.CookieJar && api.CookieJar === CookieJar,
          toughCookie: toughCookie === required.toughCookie,
          jsdom: JSDOM === required.JSDOM,
          instance: new CookieJar() instanceof required.CookieJar,
        }));
        `,
      ],
      { encoding: "utf8", timeout: 30000 },
    );
    // Then: both entries share one class and one namespace object
    expect(JSON.parse(output)).toEqual({
      cookieJar: true,
      toughCookie: true,
      jsdom: true,
      instance: true,
    });
  });
});
