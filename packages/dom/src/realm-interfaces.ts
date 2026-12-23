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
const hostFormData = hostGlobal("FormData");
const { isPrototypeOf } = Object.prototype;
type FormEntry = string | HostFile;
const HostSearchParams = URLSearchParams;

/** Gives a realm prototype every member scripts find on `host`'s own, as enumerable as they are there. */
export function ownHostMembers(prototype: object, host: object): void {
  // Node's other symbols and its `textStream` are not part of the interface.
  const names = Object.keys(host).filter((name) => name !== "textStream");
  for (const key of [...names, Symbol.iterator, Symbol.toStringTag]) {
    const descriptor = Reflect.getOwnPropertyDescriptor(host, key);
    if (!descriptor) continue;
    const { enumerable = false } = descriptor;
    const own = Reflect.getOwnPropertyDescriptor(prototype, key);
    Object.defineProperty(prototype, key, { ...descriptor, ...own, enumerable });
  }
}

/** Names a realm class and makes `instanceof` accept the host instances the engine and Node create. */
function acceptHostInstances(
  constructor: Function,
  host: abstract new (...args: never) => object,
): void {
  ownHostMembers(constructor.prototype, host.prototype);
  // The bundler renames classes that share a name with an import.
  Object.defineProperty(constructor, "name", { value: host.name, configurable: true });
  Object.defineProperty(constructor, Symbol.hasInstance, {
    configurable: true,
    value(this: unknown, value: unknown): boolean {
      return this === constructor
        ? value instanceof host ||
            Reflect.apply(Function.prototype[Symbol.hasInstance], constructor, [value])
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
  let formDataClass: typeof FormData | undefined;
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
          const file = new HostFile(...args);
          // Node's fetch builds the files of a parsed body with the global `File`, which test environments
          // replace by this one, and then accepts only its own. Its lists come from outside this realm.
          if (new.target === File && Object.getPrototypeOf(args[0]) !== realm.Array.prototype)
            return file;
          return Object.setPrototypeOf(file, new.target.prototype);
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
    exposeInterfaceMembers("File", File);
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

  /**
   * Node's FormData copies every File outside Node's prototype chain, which this realm's Files are.
   * It stores a Node copy for request bodies, and scripts read the File they appended.
   */
  function buildFormData(): typeof FormData {
    const HostFormData = hostFormData();
    const files = new WeakMap<object, HostFile>();
    const shown = (value: FormEntry): FormEntry =>
      typeof value === "string" ? value : (files.get(value) ?? value);
    function stored(
      argumentCount: number,
      value: string | HostBlob,
      fileName: string | undefined,
    ): string | HostFile {
      if (argumentCount < 2) throw new realm.TypeError("A name and a value are required");
      if (!(value instanceof HostBlob)) {
        if (fileName !== undefined) throw new realm.TypeError("Only a Blob has a file name");
        return value;
      }
      const from = value instanceof interfaces.File ? value : undefined;
      if (from && fileName === undefined && isPrototypeOf.call(HostFile.prototype, from))
        return from;
      const file =
        from && fileName === undefined && isPrototypeOf.call(interfaces.File.prototype, from)
          ? from
          : interfaces.createFile([value], fileName ?? from?.name ?? "blob", {
              type: value.type,
              lastModified: from?.lastModified ?? Date.now(),
            });
      const copy = new HostFile([file], file.name, {
        type: file.type,
        lastModified: file.lastModified,
      });
      files.set(copy, file);
      return copy;
    }
    class FormData extends HostFormData {
      override append(name: string, value: string | HostBlob, fileName?: string): void {
        Reflect.apply(super.append, this, [name, stored(arguments.length, value, fileName)]);
      }
      override set(name: string, value: string | HostBlob, fileName?: string): void {
        Reflect.apply(super.set, this, [name, stored(arguments.length, value, fileName)]);
      }
      override get(name: string): FormEntry | null {
        const value = Reflect.apply(super.get, this, arguments);
        return value === null ? null : shown(value);
      }
      override getAll(name: string): FormEntry[] {
        return Reflect.apply(super.getAll, this, arguments).map(shown);
      }
    }
    Object.defineProperty(FormData.prototype, "forEach", {
      value: function forEach(
        this: globalThis.FormData,
        callback: unknown,
        receiver: unknown = undefined,
      ) {
        if (typeof callback !== "function") throw new realm.TypeError("A callback is required");
        for (const [name, value] of this) Reflect.apply(callback, receiver, [value, name, this]);
      },
      configurable: true,
      enumerable: true,
      writable: true,
    });
    ownHostMembers(FormData.prototype, HostFormData.prototype);
    const { entries, keys } = HostFormData.prototype;
    function* shownEntries(this: globalThis.FormData): Generator<[string, FormEntry]> {
      for (const [name, value] of entries.call(this)) yield [name, shown(value)];
    }
    adoptIteration({
      name: "FormData",
      prototype: FormData.prototype,
      host: {
        entries: shownEntries,
        keys,
        *values(this: globalThis.FormData) {
          for (const [, value] of shownEntries.call(this)) yield value;
        },
      },
      realm,
    });
    return FormData;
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
    /** Creates a File of this realm for the engine, whose own lists come from outside it. */
    createFile(
      parts: readonly HostBlob[],
      name: string,
      options: ConstructorParameters<typeof HostFile>[2],
    ): HostFile {
      return new interfaces.File(realm.Array.from(parts), name, options);
    },
    get Blob(): typeof HostBlob {
      return (blobClass ??= buildBlob());
    },
    get File(): typeof HostFile {
      return (fileClass ??= buildFile());
    },
    get FormData(): typeof FormData {
      return (formDataClass ??= buildFormData());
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
