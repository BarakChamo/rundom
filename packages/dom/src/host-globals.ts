// Reads Node's own web classes once and keeps them. Test environments overwrite those globals with getters that delegate to a Window, so a Window reading them again would reach itself.

type HostName =
  | "FormData"
  | "Headers"
  | "ReadableStream"
  | "Request"
  | "Response"
  | "TransformStream"
  | "URL"
  | "WebSocket"
  | "WritableStream";

/**
 * Returns a reader that takes `name` from the global object on its first call and repeats that value afterwards.
 *
 * @remarks Node builds these classes on first read, and inspecting the property counts as a read, so nothing can be
 * captured ahead of use without paying that start-up cost. The first call must therefore come before an environment
 * overwrites the global; environments read each Window member before they publish it, which is that first call.
 */
export function hostGlobal<Name extends HostName>(name: Name): () => (typeof globalThis)[Name] {
  let cached: { value: (typeof globalThis)[Name] } | undefined;
  return () => (cached ??= { value: globalThis[name] }).value;
}
