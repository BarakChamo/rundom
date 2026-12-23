// Pins RunDOM's geometry interfaces (DOMMatrix, DOMPoint, DOMQuad, DOMRectList, WebKitCSSMatrix) to jsdom 31.3.0: reflection, conversions, arithmetic, serialization and errors.
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { JSDOM } from "@run-dom/jsdom";

const require = createRequire(import.meta.url);
const reference: { JSDOM: typeof JSDOM } = require("jsdom");

type Window = JSDOM["window"];
type Constructor = new (...args: unknown[]) => Record<string, unknown>;

const names = [
  "DOMMatrixReadOnly",
  "DOMMatrix",
  "DOMPointReadOnly",
  "DOMPoint",
  "DOMQuad",
  "DOMRectList",
  "WebKitCSSMatrix",
] as const;
const modes = [
  ["host", {}],
  ["vm", { runScripts: "dangerously" }],
] as const;

/** Runs `read` on a fresh Window of each implementation and returns RunDOM's and jsdom's answers. */
function both<T>(read: (window: Window) => T, options: object = {}): [T, T] {
  return [JSDOM, reference.JSDOM].map((Implementation) => {
    const { window } = new Implementation("<!doctype html><p>text</p>", options);
    try {
      return read(window);
    } finally {
      window.close();
    }
  }) as [T, T];
}

function constructorOf(window: Window, name: string): Constructor {
  const value: unknown = Reflect.get(window, name);
  if (typeof value !== "function") throw new Error(`Missing interface ${name}`);
  return value as Constructor;
}

/** Calls `target[name](...args)` where the static type does not know the member. */
function call(target: object, name: string, ...args: unknown[]): unknown {
  const method: unknown = Reflect.get(target, name);
  if (typeof method !== "function") throw new Error(`Missing method ${name}`);
  return Reflect.apply(method, target, args);
}

/** The result of `run`, or the thrown error's name and message, so failures compare across realms. */
function outcome(run: () => unknown): unknown {
  try {
    const value = run();
    return typeof value === "object" && value !== null && "toJSON" in value
      ? JSON.parse(JSON.stringify(value))
      : value;
  } catch (error) {
    return error instanceof Object && "name" in error && "message" in error
      ? `${String(error.name)}: ${String(error.message)}`
      : error;
  }
}

function describeFunction(value: unknown): string {
  return typeof value === "function" ? `fn(${value.name},${value.length})` : typeof value;
}

/** Own keys in order with descriptor kind, flags and function name and length. */
function shape(target: object): string[] {
  return Reflect.ownKeys(target).map((key) => {
    const descriptor = Object.getOwnPropertyDescriptor(target, key);
    if (!descriptor) return String(key);
    const flags = `${descriptor.enumerable ? "e" : "-"}${descriptor.configurable ? "c" : "-"}`;
    return "value" in descriptor
      ? `${String(key)} data ${flags}${descriptor.writable ? "w" : "-"} ${["function", "object"].includes(typeof descriptor.value) ? describeFunction(descriptor.value) : String(descriptor.value)}`
      : `${String(key)} accessor ${flags} ${describeFunction(descriptor.get)} ${describeFunction(descriptor.set)}`;
  });
}

describe("geometry interfaces against jsdom 31.3.0", () => {
  for (const [label, options] of modes)
    it(`reflects the ${label} Window's geometry interfaces like jsdom`, () => {
      // Given: a Window of each implementation.
      // When: every geometry interface object and its prototype are reflected.
      const [ours, theirs] = both(
        (window) =>
          names.map((name) => {
            const constructor = constructorOf(window, name);
            const parent: unknown = Object.getPrototypeOf(constructor);
            return [
              name,
              shape(constructor),
              shape(constructor.prototype),
              names.find((other) => constructorOf(window, other) === parent) ?? "none",
              Object.prototype.toString.call(constructor.prototype),
            ];
          }),
        options,
      );
      // Then: names, lengths, members, descriptors, statics, tags and inheritance all match.
      expect(ours).toEqual(theirs);
    });

  it("constructs matrices from sequences, typed arrays and transform lists like jsdom", () => {
    // Given: initializers of every accepted kind and the rejected ones.
    const [ours, theirs] = both((window) => {
      const DOMMatrix = constructorOf(window, "DOMMatrix");
      const ReadOnly = constructorOf(window, "DOMMatrixReadOnly") as Constructor & {
        fromFloat32Array: (array: unknown) => unknown;
        fromFloat64Array: (array: unknown) => unknown;
      };
      const inits: unknown[] = [
        undefined,
        [1, 2, 3, 4, 5, 6],
        Array.from({ length: 16 }, (_, i) => i + 1),
        new Set([1, 0, 0, 1, 7, 8]),
        "",
        "none",
        "translate(10px, 20px) rotate(45deg) scale(2, 3)",
        "rotateX(30deg) translateZ(5px)",
        "skew(10deg, 20deg) matrix(1, 2, 3, 4, 5, 6)",
        "perspective(100px)",
        "rotate(1turn)",
        "translate(10%)",
        "bogus",
        [1, 2, 3],
        123,
      ];
      // When: each is passed to both constructors and to the typed-array factories.
      return [
        ...inits.flatMap((init) => [
          outcome(() => String(new DOMMatrix(init))),
          outcome(() => Object.keys(outcome(() => new ReadOnly(init)) as object)),
          outcome(() => new ReadOnly(init)),
        ]),
        outcome(() => String(ReadOnly.fromFloat32Array(new Float32Array([1, 2, 3, 4, 5, 6])))),
        outcome(() => String(ReadOnly.fromFloat64Array(new Float64Array(16)))),
        outcome(() => ReadOnly.fromFloat32Array(new Float64Array(6))),
        outcome(() => ReadOnly.fromFloat64Array(new Float64Array(5))),
        outcome(() => Reflect.apply(ReadOnly.fromFloat32Array, ReadOnly, [])),
      ];
    });
    // Then: serializations, element values, flags and errors match.
    expect(ours).toEqual(theirs);
  });

  it("transforms matrices with the read-only and in-place operations like jsdom", () => {
    // Given: a 2D and a 3D starting matrix.
    const [ours, theirs] = both((window) => {
      const DOMMatrix = constructorOf(window, "DOMMatrix");
      const start = () => [new DOMMatrix([1, 2, 3, 4, 5, 6]), new DOMMatrix("rotateY(20deg)")];
      type Step = [string, unknown[]];
      const steps: Step[] = [
        ["translate", [3, 4]],
        ["translate", [1, 2, 3]],
        ["scale", [2]],
        ["scale", [2, 3, 4, 1, 2, 3]],
        ["scaleNonUniform", [2, 5]],
        ["scale3d", [2, 1, 1, 1]],
        ["rotate", [30]],
        ["rotate", [10, 20, 30]],
        ["rotateFromVector", [1, 1]],
        ["rotateFromVector", [0, 0]],
        ["rotateAxisAngle", [1, 2, 3, 40]],
        ["skewX", [15]],
        ["skewY", [-15]],
        ["multiply", [{ a: 2, d: 2 }]],
        ["multiply", [{ m13: 1 }]],
        ["flipX", []],
        ["flipY", []],
        ["inverse", []],
      ];
      // When: each read-only operation runs, then its in-place twin where one exists.
      return steps.flatMap(([method, args]) =>
        start().flatMap((matrix) => {
          const copy = outcome(() => call(matrix, method, ...args));
          const self = `${method}Self`;
          const inPlace =
            method === "inverse" ? "invertSelf" : method === "multiply" ? "multiplySelf" : self;
          const mutated = Reflect.get(matrix, inPlace)
            ? outcome(() => {
                call(matrix, inPlace, ...args);
                return matrix;
              })
            : "none";
          return [method, copy, mutated];
        }),
      );
    });
    // Then: every element, flag and serialization matches jsdom.
    expect(ours).toEqual(theirs);
  });

  it("validates matrix dictionaries, setters and serialization like jsdom", () => {
    // Given: dictionaries and element writes at the edges of the 2D rules.
    const [ours, theirs] = both((window) => {
      const DOMMatrix = constructorOf(window, "DOMMatrix") as Constructor & {
        fromMatrix: (init?: unknown) => unknown;
      };
      const matrix = new DOMMatrix();
      const writes = [
        outcome(() => {
          matrix.m13 = 0;
          return [matrix.is2D, matrix.isIdentity];
        }),
        outcome(() => {
          matrix.a = 2;
          matrix.m41 = 5;
          return [matrix.is2D, matrix.m11, matrix.e, matrix.isIdentity];
        }),
        outcome(() => {
          matrix.m34 = -0.5;
          return [matrix.is2D, String(matrix)];
        }),
        outcome(() => {
          matrix.m44 = 2n;
        }),
      ];
      // When: each is converted, written or serialized.
      return [
        ...writes,
        ...[
          undefined,
          null,
          { a: 1, m11: 1 },
          { a: Number.NaN, m11: Number.NaN },
          { a: 0, m11: -0 },
          { a: 2, m11: 3 },
          { is2D: true, m33: 2 },
          { is2D: false, b: 4 },
          { is2D: true, e: 7 },
          { m22: "3" },
          5,
        ].map((init) => outcome(() => DOMMatrix.fromMatrix(init))),
        outcome(() => String(call(new DOMMatrix([0, 0, 0, 0, 0, 0]), "inverse"))),
        outcome(() => call(new DOMMatrix([0, 0, 0, 0, 0, 0]), "invertSelf")),
        outcome(() =>
          String(call(new DOMMatrix(), "setMatrixValue", "scale(2) perspective(10px)")),
        ),
        outcome(() => call(new DOMMatrix(), "setMatrixValue", "nope")),
        outcome(() => call(new DOMMatrix(), "setMatrixValue")),
        outcome(() => String(new DOMMatrix(new DOMMatrix([1, 2, 3, 4, 5, 6])))),
        outcome(() =>
          Array.from(
            call(call(new DOMMatrix(), "skewX", 10) as object, "toFloat32Array") as Float32Array,
          ),
        ),
        outcome(() => constructorOf(window, "WebKitCSSMatrix") === DOMMatrix),
      ];
    });
    // Then: values, 2D flags and errors match.
    expect(ours).toEqual(theirs);
  });

  it("builds points and quads and transforms points like jsdom", () => {
    // Given: points and quads from constructors, dictionaries and rectangles.
    const [ours, theirs] = both((window) => {
      const DOMPoint = constructorOf(window, "DOMPoint") as Constructor & {
        fromPoint: (init?: unknown) => Record<string, unknown>;
      };
      const ReadOnlyPoint = constructorOf(window, "DOMPointReadOnly") as Constructor & {
        fromPoint: (init?: unknown) => Record<string, unknown>;
      };
      const DOMQuad = constructorOf(window, "DOMQuad") as Constructor & {
        fromRect: (init?: unknown) => Record<string, unknown>;
        fromQuad: (init?: unknown) => Record<string, unknown>;
      };
      const DOMMatrix = constructorOf(window, "DOMMatrix");
      const point = new DOMPoint(1, 2, 3);
      const quad = new DOMQuad({ x: 1 }, { x: 4, y: -2 }, undefined, { y: 9, w: 2 });
      const bounds = (value: Record<string, unknown>) => {
        const rect = call(value, "getBounds");
        return [Object.prototype.toString.call(rect), JSON.parse(JSON.stringify(rect))];
      };
      // When: they are read, written, converted and transformed.
      return [
        outcome(() => new ReadOnlyPoint()),
        outcome(() => point),
        outcome(() => {
          point.x = "7";
          point.w = Number.NaN;
          return point;
        }),
        outcome(() => {
          Reflect.set(new ReadOnlyPoint(), "x", 5);
          return "ignored";
        }),
        outcome(() => ReadOnlyPoint.fromPoint({ x: 1, z: 2 })),
        outcome(() => Object.prototype.toString.call(DOMPoint.fromPoint())),
        outcome(() => DOMPoint.fromPoint(3)),
        outcome(() =>
          call(
            new DOMPoint(1, 2),
            "matrixTransform",
            call(call(new DOMMatrix(), "translate", 5) as object, "scale", 2),
          ),
        ),
        outcome(() => call(new DOMPoint(1, 2, 3, 1), "matrixTransform", { m13: 1, m43: 4 })),
        outcome(() =>
          Object.prototype.toString.call(
            call(new ReadOnlyPoint(), "matrixTransform", { is2D: true }),
          ),
        ),
        outcome(() => new ReadOnlyPoint(1n)),
        outcome(() => quad),
        outcome(() => [quad.p1 === quad.p1, Object.prototype.toString.call(quad.p1)]),
        outcome(() => bounds(quad)),
        outcome(() => bounds(DOMQuad.fromRect({ x: 1, y: 2, width: -3, height: 4 }))),
        outcome(() => DOMQuad.fromRect()),
        outcome(() => DOMQuad.fromQuad({ p1: { x: 1 }, p3: new DOMPoint(5, 6) })),
        outcome(() => DOMQuad.fromQuad("x")),
      ];
    });
    // Then: every coordinate, tag and error matches.
    expect(ours).toEqual(theirs);
  });

  it("returns an empty DOMRectList from getClientRects like jsdom", () => {
    // Given: an element in each implementation.
    const [ours, theirs] = both((window) => {
      const element = window.document.querySelector("p");
      if (!element) throw new Error("Expected a paragraph");
      const list = element.getClientRects();
      const DOMRectList = constructorOf(window, "DOMRectList");
      // When: the list is inspected, iterated and its interface constructed.
      return [
        Object.prototype.toString.call(list),
        list instanceof DOMRectList,
        list === element.getClientRects(),
        list.length,
        list.item(0),
        [...list],
        Object.keys(list),
        outcome(() => Reflect.apply(list.item, list, [])),
        outcome(() => new DOMRectList()),
      ];
    });
    // Then: it is an empty, non-constructible DOMRectList in both.
    expect(ours).toEqual(theirs);
  });

  it("rejects members called on the wrong object like jsdom", () => {
    // Given: members of each interface and receivers of the wrong kind.
    const [ours, theirs] = both((window) => {
      const prototype = (name: string) => constructorOf(window, name).prototype;
      const call = (name: string, key: string, receiver: unknown) =>
        outcome(() => {
          const descriptor = Object.getOwnPropertyDescriptor(prototype(name), key);
          const member = descriptor?.get ?? descriptor?.value;
          return Reflect.apply(member, receiver, [0]);
        });
      const readOnly = new (constructorOf(window, "DOMMatrixReadOnly"))();
      const point = new (constructorOf(window, "DOMPointReadOnly"))();
      // When: each member runs against a foreign receiver.
      return [
        call("DOMMatrixReadOnly", "a", point),
        call("DOMMatrixReadOnly", "translate", {}),
        call("DOMMatrix", "translateSelf", readOnly),
        call("DOMMatrix", "m11", readOnly),
        call("DOMPointReadOnly", "x", readOnly),
        call("DOMPoint", "x", point),
        call("DOMQuad", "p1", point),
        call("DOMQuad", "getBounds", undefined),
        call("DOMRectList", "length", {}),
        call("DOMRectList", "item", point),
      ];
    });
    // Then: the TypeError messages match.
    expect(ours).toEqual(theirs);
  });
});
