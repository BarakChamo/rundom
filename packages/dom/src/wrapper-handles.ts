// Memoizes canonical public wrappers directly on private raw nodes without an external key registry.
import type { DefaultTreeAdapterTypes as Raw } from "parse5";
/**
 * Creates one opaque raw-node handle store; raw nodes own exactly the wrapper lifetime they already owned.
 *
 * @remarks The handle is a module-private symbol key rather than a private field: V8 caches a
 * missing symbol key but not a missing private field, so `#handle in node` cost about 12 ns on every
 * node not yet wrapped. Raw nodes never reach script, so the key is unobservable.
 */
export function createWrapperHandles(): {
  get: (node: Raw.Node) => object | undefined;
  set: (node: Raw.Node, handle: object) => void;
} {
  const handle = Symbol("handle");
  type Handled = Raw.Node & { [handle]?: object };
  return {
    get: (node) => (node as Handled)[handle],
    set: (node, value) => {
      (node as Handled)[handle] = value;
    },
  };
}
