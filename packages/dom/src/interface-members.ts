// WebIDL makes every attribute and operation of an interface enumerable, and page code lists them with `for…in`, spread and `Object.keys`; class syntax defines members non-enumerable. This marks them after the class exists.

const enumerable = { enumerable: true };
// Interface classes are rebuilt for every Window with the same members, so the names to mark are found once per process.
const memberNames = new Map<string, readonly string[]>();

/**
 * Makes the own members of `constructor.prototype` enumerable, as on jsdom's generated interfaces.
 *
 * @param name - The interface name; the members to mark are remembered under it.
 */
export function exposeInterfaceMembers(name: string, constructor: unknown): void {
  if (typeof constructor !== "function") return;
  const prototype: unknown = constructor.prototype;
  if (typeof prototype !== "object" || prototype === null) return;
  let names = memberNames.get(name);
  if (!names) {
    names = Object.getOwnPropertyNames(prototype).filter((key) => {
      const descriptor = Object.getOwnPropertyDescriptor(prototype, key);
      return key !== "constructor" && descriptor?.configurable && !descriptor.enumerable;
    });
    memberNames.set(name, names);
  }
  for (const key of names) {
    // shortcut: a member only some Windows define stays hidden unless the first Window had it; rescan per Window if one appears.
    if (Object.hasOwn(prototype, key)) Object.defineProperty(prototype, key, enumerable);
  }
}

/**
 * Gives interfaces with indexed properties Array's own iterator, as WebIDL does: it reads `length` and the
 * indices at every step, so iteration stays live and needs no brand.
 */
export function iterateAsArray(...interfaces: { prototype: object }[]): void {
  for (const { prototype } of interfaces) {
    Object.defineProperty(prototype, Symbol.iterator, {
      value: Array.prototype[Symbol.iterator],
      writable: true,
      configurable: true,
    });
  }
}

/** Marks the members of every interface in a record of lazily built interfaces and returns the record. */
export function exposeInterfaces<Interfaces extends object>(interfaces: Interfaces): Interfaces {
  for (const [name, value] of Object.entries(interfaces)) exposeInterfaceMembers(name, value);
  return interfaces;
}
