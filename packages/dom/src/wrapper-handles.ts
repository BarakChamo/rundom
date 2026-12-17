// Memoizes canonical public wrappers directly on private raw nodes without an external key registry.
import type { DefaultTreeAdapterTypes as Raw } from "parse5";

import { handleSlot as handle } from "./raw-nodes.js";
/**
 * Creates one opaque raw-node handle store; raw nodes own exactly the wrapper lifetime they already owned.
 *
 * @remarks The handle is a symbol slot every raw-node creator declares (`raw-nodes.ts`) rather than
 * a private field: V8 caches a symbol key but not a missing private field, so `#handle in node`
 * cost about 12 ns on every node not yet wrapped. Raw nodes never reach script, so the key is
 * unobservable. Call it once per process: every store shares the one slot.
 */
export function createWrapperHandles(): {
  get: (node: Raw.Node) => object | undefined;
  set: (node: Raw.Node, handle: object) => void;
} {
  type Handled = Raw.Node & { [handle]?: object };
  return {
    get: (node) => (node as Handled)[handle],
    set: (node, value) => {
      (node as Handled)[handle] = value;
    },
  };
}
