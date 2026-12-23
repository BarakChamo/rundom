// Declares the opt-in RunDOM Vitest environment.
import type { Context } from "node:vm";

/**
 * Vitest `environmentOptions.jsdom`: every JSDOM constructor option plus `html`, `console`, `cookieJar` and
 * `userAgent`, with the built-in jsdom environment's defaults.
 */
export type RunDomEnvironmentOptions = Readonly<Record<string, unknown>>;

/** Vitest environment object; Vitest calls `setup`, or `setupVM` in a VM pool, once per test file. */
declare const environment: {
  name: "rundom";
  viteEnvironment: "client";
  setup: (
    global: object,
    options: { jsdom?: RunDomEnvironmentOptions },
  ) => Promise<{ teardown: (global: object) => void }>;
  setupVM: (options: { jsdom?: RunDomEnvironmentOptions }) => {
    getVmContext: () => Context;
    teardown: () => void;
  };
};
export default environment;
