// Gives a script realm its own Blob, File, Headers and URLSearchParams over Node's classes, so that what they return belongs to the realm.
import { Blob as HostBlob, File as HostFile } from "node:buffer";
import { hostGlobal } from "./host-globals.js";
import { exposeInterfaceMembers } from "./interface-members.js";

type Realm = typeof globalThis;
type Entries = {
  entries(): Iterator<unknown>;
  keys(): Iterator<unknown>;
  values(): Iterator<unknown>;
};

const hostHeaders = hostGlobal("Headers");
const HostSearchParams = URLSearchParams;

/** Makes `instanceof` accept the instances the engine and Node create from the host class. */
function acceptHostInstances(
  constructor: Function,
  host: abstract new (...args: never) => object,
): void {
  Object.defineProperty(constructor, Symbol.hasInstance, {
    configurable: true,
    value(this: unknown, value: unknown): boolean {
      return this === constructor
        ? value instanceof host
        : Reflect.apply(Function.prototype[Symbol.hasInstance], this, [value]);
    },
  });
}

/** Defines the iteration methods of `host` on `prototype`, with iterators and results of `realm`. */
function adoptIteration(input: {
  name: string;
  prototype: object;
  host: Entries;
  realm: Realm;
}): void {
  const { name, prototype, host, realm } = input;
  const hostIterators = new WeakMap<object, Iterator<unknown>>();
  const arrayIterator: object = Object.getPrototypeOf(new realm.Array<unknown>().values());
  const iteratorPrototype: object = Object.create(Object.getPrototypeOf(arrayIterator), {
    [Symbol.toStringTag]: { value: `${name} Iterator`, configurable: true },
    next: {
      configurable: true,
      enumerable: true,
      writable: true,
      value: function next(this: object): IteratorResult<unknown> {
        const iterator = hostIterators.get(this);
        if (!iterator) throw new realm.TypeError(`Expected a ${name} Iterator`);
        const { done, value } = iterator.next();
        return Object.assign(new realm.Object(), {
          value: Array.isArray(value) ? realm.Array.from(value) : value,
          done,
        }) as IteratorResult<unknown>;
      },
    },
  });
  const methods = Object.fromEntries(
    (["entries", "keys", "values"] as const).map((key) => [
      key,
      {
        [key](this: object): object {
          const iterator: object = Object.create(iteratorPrototype);
          hostIterators.set(iterator, Reflect.apply(host[key], this, []));
          return iterator;
        },
      }[key],
    ]),
  );
  for (const [key, value] of Object.entries(methods))
    Object.defineProperty(prototype, key, {
      value,
      configurable: true,
      enumerable: true,
      writable: true,
    });
  Object.defineProperty(prototype, Symbol.iterator, {
    value: methods["entries"],
    configurable: true,
    writable: true,
  });
}

/** Creates the interfaces of one script realm, each built on its first use. */
export function createRealmInterfaces(realm: Realm) {
  let blobClass: typeof HostBlob | undefined;
  let fileClass: typeof HostFile | undefined;
  let headersClass: typeof Headers | undefined;
  let searchParamsClass: typeof URLSearchParams | undefined;

  async function readBytes(blob: HostBlob): Promise<Uint8Array<ArrayBuffer>> {
    return new realm.Uint8Array(await HostBlob.prototype.arrayBuffer.call(blob)).slice();
  }

  function buildBlob(): typeof HostBlob {
    class Blob extends HostBlob {
      override arrayBuffer(): Promise<ArrayBuffer> {
        return realm.Promise.resolve(readBytes(this)).then(({ buffer }) => buffer);
      }
      override bytes(): Promise<Uint8Array<ArrayBuffer>> {
        return realm.Promise.resolve(readBytes(this));
      }
      override slice(start?: number, end?: number, contentType?: string): HostBlob {
        return Object.setPrototypeOf(super.slice(start, end, contentType), Blob.prototype);
      }
    }
    acceptHostInstances(Blob, HostBlob);
    exposeInterfaceMembers("Blob", Blob);
    return Blob;
  }

  function buildFile(): typeof HostFile {
    // A Node File keeps its state in private fields, so it can take the prototype of this realm.
    const File: typeof HostFile = Object.setPrototypeOf(
      class File {
        constructor(...args: ConstructorParameters<typeof HostFile>) {
          return Object.setPrototypeOf(new HostFile(...args), new.target.prototype);
        }
      },
      interfaces.Blob,
    );
    Object.setPrototypeOf(File.prototype, interfaces.Blob.prototype);
    for (const key of ["name", "lastModified", Symbol.toStringTag]) {
      const descriptor = Object.getOwnPropertyDescriptor(HostFile.prototype, key);
      if (descriptor) Object.defineProperty(File.prototype, key, descriptor);
    }
    Object.defineProperty(File, "length", { value: 2, configurable: true });
    acceptHostInstances(File, HostFile);
    return File;
  }

  function buildHeaders(): typeof Headers {
    const HostHeaders = hostHeaders();
    class Headers extends HostHeaders {}
    adoptIteration({
      name: "Headers",
      prototype: Headers.prototype,
      host: HostHeaders.prototype,
      realm,
    });
    acceptHostInstances(Headers, HostHeaders);
    return Headers;
  }

  function buildSearchParams(): typeof URLSearchParams {
    class URLSearchParams extends HostSearchParams {
      constructor(init: ConstructorParameters<typeof HostSearchParams>[0] = "") {
        super(pairs(init));
      }
    }
    // Node reads `Symbol.iterator` twice; author code can observe that it must be once.
    function pairs(
      init: ConstructorParameters<typeof HostSearchParams>[0],
    ): ConstructorParameters<typeof HostSearchParams>[0] {
      if ((typeof init !== "object" && typeof init !== "function") || init === null) return init;
      const iterate: unknown = Reflect.get(init, Symbol.iterator);
      if (typeof iterate !== "function") return init;
      return Array.from<[string, string]>({
        [Symbol.iterator]: () => Reflect.apply(iterate, init, []),
      });
    }
    adoptIteration({
      name: "URLSearchParams",
      prototype: URLSearchParams.prototype,
      host: HostSearchParams.prototype,
      realm,
    });
    acceptHostInstances(URLSearchParams, HostSearchParams);
    return URLSearchParams;
  }

  const interfaces = {
    get Blob(): typeof HostBlob {
      return (blobClass ??= buildBlob());
    },
    get File(): typeof HostFile {
      return (fileClass ??= buildFile());
    },
    get Headers(): typeof Headers {
      return (headersClass ??= buildHeaders());
    },
    get URLSearchParams(): typeof URLSearchParams {
      return (searchParamsClass ??= buildSearchParams());
    },
  };
  return interfaces;
}
