// Loads the Node facade in the host module cache, including from VM test loaders.
const { createRequire } = process.getBuiltinModule("node:module");

const implementation = createRequire(__filename)("./jsdom-implementation.cjs");

// Same names, order and accessor descriptors as the bundled module object; the cookie exports
// read through to tough-cookie only when first accessed, so a Window that never uses cookies skips it.
module.exports = Object.defineProperties(
  {},
  {
    __esModule: { value: true },
    CookieJar: { get: () => implementation.loadCookies().CookieJar, enumerable: true },
    JSDOM: { get: () => implementation.JSDOM, enumerable: true },
    VirtualConsole: { get: () => implementation.VirtualConsole, enumerable: true },
    requestInterceptor: { get: () => implementation.requestInterceptor, enumerable: true },
    toughCookie: { get: () => implementation.loadCookies().toughCookie, enumerable: true },
  },
);
