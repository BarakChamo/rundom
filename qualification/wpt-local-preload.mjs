// Loaded by wpt-local.mjs into every test process and the threads it starts: *.test hosts resolve to the local
// server, and jsdom's public entry resolves to the build named by WPT_LOCAL_ENTRY when one is given.
import dns from "node:dns";
import { registerHooks } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const systemLookup = dns.lookup;
dns.lookup = (host, options, callback) => {
  if (typeof options === "function") [options, callback] = [{}, options];
  if (!host.endsWith(".test") || host.startsWith("nonexistent."))
    return systemLookup(host, options, callback);
  const address = "127.0.0.1";
  process.nextTick(() =>
    options?.all ? callback(null, [{ address, family: 4 }]) : callback(null, address, 4),
  );
};
if (process.env.WPT_LOCAL_ENTRY) {
  const referenceEntry = pathToFileURL(join(process.env.WPT_CHECKOUT, "lib/api.js")).href;
  const candidate = pathToFileURL(process.env.WPT_LOCAL_ENTRY).href;
  registerHooks({
    resolve(specifier, context, nextResolve) {
      const resolved = nextResolve(specifier, context);
      return resolved.url === referenceEntry
        ? { ...resolved, url: candidate, format: "commonjs" }
        : resolved;
    },
  });
}
