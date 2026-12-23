// Builds one Window's geometry interfaces (DOMMatrix, DOMPoint, DOMQuad, DOMRectList), ported from jsdom 31.3.0's living/geometry.
import { createRequire } from "node:module";
import { types } from "node:util";

const require = createRequire(import.meta.url);

/** Column-major 4×4 matrix elements and whether the matrix is flagged 2D. */
type MatrixState = { m: number[]; is2D: boolean; readonly mutable: boolean };
type PointState = { x: number; y: number; z: number; w: number; readonly mutable: boolean };
type PointInit = { w: number; x: number; y: number; z: number };

// Module-wide, like jsdom's interface descriptors: a method of one Window accepts another Window's instance.
const matrices = new WeakMap<object, MatrixState>();
const points = new WeakMap<object, PointState>();
const quads = new WeakMap<object, readonly [object, object, object, object]>();
const rectLists = new WeakSet<object>();

const elementNames = [
  "m11",
  "m12",
  "m13",
  "m14",
  "m21",
  "m22",
  "m23",
  "m24",
  "m31",
  "m32",
  "m33",
  "m34",
  "m41",
  "m42",
  "m43",
  "m44",
] as const;
const aliases: Readonly<Record<string, string>> = {
  m11: "a",
  m12: "b",
  m21: "c",
  m22: "d",
  m41: "e",
  m42: "f",
};
const identity: readonly number[] = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
// Indices of a, b, c, d, e and f (m11, m12, m21, m22, m41, m42).
const twoD: readonly number[] = [0, 1, 4, 5, 12, 13];
const twoDIndices = new Set(twoD);

function from2D(a: number, b: number, c: number, d: number, e: number, f: number): number[] {
  return [a, b, 0, 0, c, d, 0, 0, 0, 0, 1, 0, e, f, 0, 1];
}

function entry(matrix: readonly number[], index: number): number {
  return matrix[index] ?? Number.NaN;
}

function multiply(left: readonly number[], right: readonly number[], is2D: boolean): number[] {
  const l = (index: number) => entry(left, index);
  const r = (index: number) => entry(right, index);
  if (is2D) {
    return from2D(
      l(0) * r(0) + l(4) * r(1),
      l(1) * r(0) + l(5) * r(1),
      l(0) * r(4) + l(4) * r(5),
      l(1) * r(4) + l(5) * r(5),
      l(0) * r(12) + l(4) * r(13) + l(12),
      l(1) * r(12) + l(5) * r(13) + l(13),
    );
  }
  return Array.from({ length: 16 }, (_, index) => {
    const column = index - (index % 4);
    const row = index % 4;
    return (
      l(row) * r(column) +
      l(4 + row) * r(column + 1) +
      l(8 + row) * r(column + 2) +
      l(12 + row) * r(column + 3)
    );
  });
}

function translation(tx: number, ty: number, tz: number): number[] {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, tx, ty, tz, 1];
}

function scaling(sx: number, sy: number, sz: number): number[] {
  return [sx, 0, 0, 0, 0, sy, 0, 0, 0, 0, sz, 0, 0, 0, 0, 1];
}

const toRadians = (degrees: number) => (degrees * Math.PI) / 180;

// https://drafts.csswg.org/css-transforms-2/#Rotate3dDefined
function rotation(x: number, y: number, z: number, angle: number): number[] {
  const largest = Math.max(Math.abs(x), Math.abs(y), Math.abs(z));
  if (largest === 0 || angle === 0) return identity.slice();
  // The norm can overflow or lose precision even when every coordinate is finite.
  const length = Math.hypot(x / largest, y / largest, z / largest);
  const ux = x / largest / length;
  const uy = y / largest / length;
  const uz = z / largest / length;
  const radians = toRadians(angle % 360);
  const sin = Math.sin(radians);
  const t = 2 * Math.sin(radians / 2) ** 2;
  return [
    1 - t * (uy * uy + uz * uz),
    t * ux * uy + sin * uz,
    t * ux * uz - sin * uy,
    0,
    t * ux * uy - sin * uz,
    1 - t * (ux * ux + uz * uz),
    t * uy * uz + sin * ux,
    0,
    t * ux * uz + sin * uy,
    t * uy * uz - sin * ux,
    1 - t * (ux * ux + uy * uy),
    0,
    0,
    0,
    0,
    1,
  ];
}

function skew(ax: number, ay: number): number[] {
  return from2D(1, Math.tan(toRadians(ay % 180)), Math.tan(toRadians(ax % 180)), 1, 0, 0);
}

// Rounds an exact quotient to the nearest double, including subnormal results.
function divideIntegers(numerator: bigint, denominator: bigint): number {
  if (numerator === 0n) return 0;
  const sign = numerator < 0n === denominator < 0n ? 1 : -1;
  const n = numerator < 0n ? -numerator : numerator;
  const d = denominator < 0n ? -denominator : denominator;
  let exponent = n.toString(2).length - d.toString(2).length;
  if (n << BigInt(-exponent) < d) --exponent;
  // A double has 53 significant bits. Its smallest representable unit is 2^-1074.
  const unitExponent = Math.max(-1074, exponent - 52);
  const dividend = n << BigInt(Math.max(0, -unitExponent));
  const divisor = d << BigInt(Math.max(0, unitExponent));
  let significand = dividend / divisor;
  const twiceRemainder = 2n * (dividend % divisor);
  if (twiceRemainder > divisor || (twiceRemainder === divisor && significand % 2n !== 0n))
    ++significand;
  return sign * Number(significand) * 2 ** unitExponent;
}

function inverse(matrix: readonly number[]): number[] | null {
  if (!matrix.every(Number.isFinite)) return null;
  // Every finite double is an integer times a power of two. Express all elements in a common
  // unit so the determinant and cofactors are exact even when products overflow or cancel.
  const exponents = matrix.map((value) =>
    Number.isInteger(value) ? 0 : Math.max(-1074, Math.floor(Math.log2(Math.abs(value))) - 53),
  );
  const unitExponent = Math.min(...exponents);
  const integers = matrix.map(
    (value, i) =>
      BigInt(value / 2 ** entry(exponents, i)) << BigInt(entry(exponents, i) - unitExponent),
  );
  const at = (list: readonly bigint[], index: number) => list[index] ?? 0n;
  // The adjugate is the transpose of the matrix of cofactors.
  const adjugate = integers.map((_, index) => {
    const row = Math.floor(index / 4);
    const column = index % 4;
    const minorElements = integers.filter(
      (_element, j) => j % 4 !== row && Math.floor(j / 4) !== column,
    );
    const [a, b, c, d, e, f, g, h, i] = Array.from({ length: 9 }, (_v, k) =>
      at(minorElements, k),
    ) as [bigint, bigint, bigint, bigint, bigint, bigint, bigint, bigint, bigint];
    const minor = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
    return (row + column) % 2 === 0 ? minor : -minor;
  });
  const determinant =
    at(integers, 0) * at(adjugate, 0) +
    at(integers, 1) * at(adjugate, 4) +
    at(integers, 2) * at(adjugate, 8) +
    at(integers, 3) * at(adjugate, 12);
  if (determinant === 0n) return null;
  return adjugate.map((cofactor) => divideIntegers(cofactor << BigInt(-unitExponent), determinant));
}

/**
 * Parses a CSS transform list with jsdom's own grammar, which also owns the CSS engine's parsing.
 * @returns null when the text is not a valid `<transform-list>` or `none`.
 */
function parseTransformList(value: string): { matrix: number[]; is2D: boolean } | null {
  const {
    parseTransformList: parse,
  }: {
    parseTransformList: (value: string) => { matrix: number[]; is2D: boolean } | null;
  } = require("rundom-css-reference/lib/jsdom/living/geometry/parse-transform-list.js");
  return parse(value);
}

/** An empty DOMRectList, the only kind a Window without layout returns. */
type EmptyRectList = {
  readonly length: number;
  item: (index: number) => null;
  [Symbol.iterator]: () => ArrayIterator<never>;
};

/** Marks a geometry DOMRectList created for `getClientRects()`; its constructor is illegal. */
export function createRectList(prototype: EmptyRectList): EmptyRectList {
  const list: EmptyRectList = Object.create(prototype);
  rectLists.add(list);
  return list;
}

/**
 * Creates the geometry interfaces of one Window, with jsdom 31.3.0's members, conversions,
 * error messages and arithmetic.
 *
 * @param input.realm - The global whose intrinsics (TypeError, typed arrays, Array's iterator, the
 * Object prototype of `toJSON()` results) the interfaces use: the script realm, or the host global.
 * @param input.DOMRect - The Window's DOMRect, which `DOMQuad.getBounds()` returns.
 * @remarks `WebKitCSSMatrix` is `DOMMatrix` itself, as in jsdom; the Window exposes it by that name.
 */
export function createGeometry(input: {
  realm: typeof globalThis;
  DOMException: typeof globalThis.DOMException;
  DOMRect: new (x: number, y: number, width: number, height: number) => object;
}) {
  const { realm, DOMException, DOMRect } = input;
  const RealmTypeError = realm.TypeError;
  const objectPrototype: object = realm.Object.prototype;

  function brandError(context: string, name: string): TypeError {
    return new RealmTypeError(
      `'${context}' called on an object that is not a valid instance of ${name}.`,
    );
  }
  function matrixOf(self: unknown, name: string, context: string): MatrixState {
    const state = typeof self === "object" && self !== null ? matrices.get(self) : undefined;
    if (!state || (name === "DOMMatrix" && !state.mutable)) throw brandError(context, name);
    return state;
  }
  function pointOf(self: unknown, name: string, context: string): PointState {
    const state = typeof self === "object" && self !== null ? points.get(self) : undefined;
    if (!state || (name === "DOMPoint" && !state.mutable)) throw brandError(context, name);
    return state;
  }
  function quadOf(self: unknown, context: string): readonly [object, object, object, object] {
    const state = typeof self === "object" && self !== null ? quads.get(self) : undefined;
    if (!state) throw brandError(context, "DOMQuad");
    return state;
  }
  function requireArguments(count: number, context: string, given: number): void {
    if (given < count)
      throw new RealmTypeError(
        `${context}: ${count} argument required, but only ${given} present.`,
      );
  }

  // Web IDL `unrestricted double`, `boolean` and `DOMString`, with webidl-conversions' messages.
  function double(value: unknown, context: string): number {
    if (typeof value === "bigint")
      throw new RealmTypeError(`${context} is a BigInt which cannot be converted to a number.`);
    return Number(value);
  }
  function optional(value: unknown, fallback: number, context: string): number {
    return value === undefined ? fallback : double(value, context);
  }
  function string(value: unknown, context: string): string {
    if (typeof value === "symbol")
      throw new RealmTypeError(`${context} is a symbol, which cannot be converted to a string.`);
    return String(value);
  }
  function dictionary(value: unknown, context: string): (key: string) => unknown {
    if (value === undefined || value === null) return () => undefined;
    if (typeof value !== "object" && typeof value !== "function")
      throw new RealmTypeError(`${context} is not an object.`);
    return (key) => Reflect.get(value, key);
  }
  // Members are read in the IDL's order: inherited dictionary first, then lexicographic.
  function pointInit(value: unknown, context: string): PointInit {
    const read = dictionary(value, context);
    const member = (key: string, fallback: number) =>
      optional(read(key), fallback, `${context}'s '${key}' member`);
    return { w: member("w", 1), x: member("x", 0), y: member("y", 0), z: member("z", 0) };
  }
  function rectInit(value: unknown, context: string) {
    const read = dictionary(value, context);
    const member = (key: string) => optional(read(key), 0, `${context}'s '${key}' member`);
    return { height: member("height"), width: member("width"), x: member("x"), y: member("y") };
  }
  // https://drafts.csswg.org/geometry/#create-a-dommatrix-from-the-dictionary
  function matrixInit(value: unknown, context: string): { m: number[]; is2D: boolean } {
    const read = dictionary(value, context);
    const member = (key: string) => {
      const raw = read(key);
      return raw === undefined ? undefined : double(raw, `${context}'s '${key}' member`);
    };
    const flat = Object.fromEntries(
      ["a", "b", "c", "d", "e", "f", "m11", "m12", "m21", "m22", "m41", "m42"].map((key) => [
        key,
        member(key),
      ]),
    );
    const rawIs2D = read("is2D");
    const requested = rawIs2D === undefined ? undefined : Boolean(rawIs2D);
    const depth = (key: string, fallback: number) =>
      optional(read(key), fallback, `${context}'s '${key}' member`);
    const m13 = depth("m13", 0);
    const m14 = depth("m14", 0);
    const m23 = depth("m23", 0);
    const m24 = depth("m24", 0);
    const m31 = depth("m31", 0);
    const m32 = depth("m32", 0);
    const m33 = depth("m33", 1);
    const m34 = depth("m34", 0);
    const m43 = depth("m43", 0);
    const m44 = depth("m44", 1);
    // https://drafts.csswg.org/geometry/#matrix-validate-and-fixup-2d
    const fixed = (name: string) => {
      const alias = aliases[name] ?? name;
      const own = flat[name];
      const aliased = flat[alias];
      if (own === undefined) return aliased ?? (name === "m11" || name === "m22" ? 1 : 0);
      if (aliased !== undefined && own !== aliased && !Object.is(own, aliased))
        throw new RealmTypeError(`Conflicting values for ${name} and ${alias}.`);
      return own;
    };
    const [m11, m12, m21, m22, m41, m42] = ["m11", "m12", "m21", "m22", "m41", "m42"].map(fixed);
    const m = [m11, m12, m13, m14, m21, m22, m23, m24, m31, m32, m33, m34, m41, m42, m43, m44].map(
      (element) => element ?? Number.NaN,
    );
    const is2D = m.every((element, i) => twoDIndices.has(i) || element === identity[i]);
    if (requested && !is2D) throw new RealmTypeError("A 2D matrix cannot contain 3D components.");
    if (requested ?? is2D)
      return { m: from2D(...(twoD.map((i) => entry(m, i)) as Six)), is2D: true };
    return { m, is2D: false };
  }
  type Six = [number, number, number, number, number, number];

  function matrixFromSequence(sequence: readonly number[], message: string) {
    if (sequence.length === 6) return { m: from2D(...(sequence as Six)), is2D: true };
    if (sequence.length === 16) return { m: sequence.slice(), is2D: false };
    throw new RealmTypeError(message);
  }
  function matrixFromString(value: string) {
    const parsed = parseTransformList(value);
    if (parsed === null) throw new DOMException("Invalid CSS transform list.", "SyntaxError");
    return { m: parsed.matrix, is2D: parsed.is2D };
  }
  function makeMatrix(mutable: boolean, init: { m: number[]; is2D: boolean }): object {
    const matrix: object = Object.create(
      mutable ? DOMMatrix.prototype : DOMMatrixReadOnly.prototype,
    );
    matrices.set(matrix, { m: init.m, is2D: init.is2D, mutable });
    return matrix;
  }
  function makePoint(mutable: boolean, init: PointInit): object {
    const point: object = Object.create(mutable ? DOMPoint.prototype : DOMPointReadOnly.prototype);
    points.set(point, { x: init.x, y: init.y, z: init.z, w: init.w, mutable });
    return point;
  }
  function transformPoint(m: readonly number[], { x, y, z, w }: PointInit): object {
    const [px = 0, py = 0, pz = 0, pw = 0] = [0, 1, 2, 3].map(
      (row) =>
        entry(m, row) * x + entry(m, row + 4) * y + entry(m, row + 8) * z + entry(m, row + 12) * w,
    );
    return makePoint(true, { x: px, y: py, z: pz, w: pw });
  }
  function fromTypedArray(
    mutable: boolean,
    array: unknown,
    kind: "Float32Array" | "Float64Array",
    context: string,
    given: number,
  ): object {
    requireArguments(1, context, given);
    const matches = kind === "Float32Array" ? types.isFloat32Array : types.isFloat64Array;
    if (!matches(array))
      throw new RealmTypeError(`${context}: parameter 1 is not a ${kind} object.`);
    return makeMatrix(
      mutable,
      matrixFromSequence(Array.from(array), "Expected a typed array of 6 or 16 numbers."),
    );
  }
  function newObject(properties: object): object {
    return Object.assign(Object.create(objectPrototype) as object, properties);
  }

  // The mutating steps of DOMMatrix, shared by the read-only methods that apply them to a copy.
  function postMultiply(state: MatrixState, other: readonly number[], is2D: boolean): void {
    state.is2D &&= is2D;
    state.m = multiply(state.m, other, state.is2D);
  }
  function translateSelf(state: MatrixState, tx: number, ty: number, tz: number): void {
    postMultiply(state, translation(tx, ty, tz), tz === 0);
  }
  function scaleSelf(
    state: MatrixState,
    scaleX: number,
    scaleY: number | undefined,
    scaleZ: number,
    originX: number,
    originY: number,
    originZ: number,
  ): void {
    translateSelf(state, originX, originY, originZ);
    postMultiply(state, scaling(scaleX, scaleY ?? scaleX, scaleZ), scaleZ === 1);
    translateSelf(state, -originX, -originY, -originZ);
  }
  function rotateSelf(state: MatrixState, x: number, y?: number, z?: number): void {
    const [rotX, rotY, rotZ] = y === undefined && z === undefined ? [0, 0, x] : [x, y ?? 0, z ?? 0];
    postMultiply(state, rotation(0, 0, 1, rotZ), true);
    postMultiply(state, rotation(0, 1, 0, rotY), rotY === 0);
    postMultiply(state, rotation(1, 0, 0, rotX), rotX === 0);
  }
  function rotateFromVectorSelf(state: MatrixState, x: number, y: number): void {
    rotateSelf(state, x === 0 && y === 0 ? 0 : (Math.atan2(y, x) * 180) / Math.PI);
  }
  function invertSelf(state: MatrixState): void {
    const inverted = inverse(state.m);
    if (inverted === null) {
      state.m = state.m.map(() => Number.NaN);
      state.is2D = false;
    } else state.m = inverted;
  }
  /** Applies `step` to a mutable copy of a matrix and returns the copy, as the read-only methods do. */
  function copyWith(source: MatrixState, step: (state: MatrixState) => void): object {
    const state: MatrixState = { m: source.m.slice(), is2D: source.is2D, mutable: true };
    const copy: object = Object.create(DOMMatrix.prototype);
    matrices.set(copy, state);
    step(state);
    return copy;
  }
  const readOnlyArgument = (method: string, index: number) =>
    `Failed to execute '${method}' on 'DOMMatrixReadOnly': parameter ${index}`;
  const mutableArgument = (method: string, index: number) =>
    `Failed to execute '${method}' on 'DOMMatrix': parameter ${index}`;

  class DOMMatrixReadOnly {
    constructor(init: unknown = undefined) {
      const mutable = this instanceof DOMMatrix;
      const context = `Failed to construct '${mutable ? "DOMMatrix" : "DOMMatrixReadOnly"}': parameter 1`;
      let state: { m: number[]; is2D: boolean };
      if (init === undefined) state = { m: identity.slice(), is2D: true };
      else if (
        (typeof init === "object" || typeof init === "function") &&
        init !== null &&
        Reflect.get(init, Symbol.iterator) != null
      )
        state = matrixFromSequence(
          Array.from(init as Iterable<unknown>, (item) => double(item, `${context}'s element`)),
          "Expected a sequence of 6 or 16 numbers.",
        );
      else state = matrixFromString(string(init, context));
      matrices.set(this, { m: state.m, is2D: state.is2D, mutable });
    }

    static fromMatrix(other: unknown = undefined): object {
      return makeMatrix(false, matrixInit(other, readOnlyArgument("fromMatrix", 1)));
    }
    static fromFloat32Array(array32: unknown): object {
      const context = "Failed to execute 'fromFloat32Array' on 'DOMMatrixReadOnly'";
      return fromTypedArray(false, array32, "Float32Array", context, arguments.length);
    }
    static fromFloat64Array(array64: unknown): object {
      const context = "Failed to execute 'fromFloat64Array' on 'DOMMatrixReadOnly'";
      return fromTypedArray(false, array64, "Float64Array", context, arguments.length);
    }

    translate(tx: unknown = undefined, ty: unknown = undefined, tz: unknown = undefined): object {
      const source = matrixOf(this, "DOMMatrixReadOnly", "translate");
      const args = [tx, ty, tz].map((value, i) =>
        optional(value, 0, readOnlyArgument("translate", i + 1)),
      ) as [number, number, number];
      return copyWith(source, (state) => translateSelf(state, ...args));
    }
    scale(...input: unknown[]): object {
      const source = matrixOf(this, "DOMMatrixReadOnly", "scale");
      const [x, y, z, ox, oy, oz] = scaleArguments(input, readOnlyArgument.bind(null, "scale"));
      return copyWith(source, (state) => scaleSelf(state, x, y, z, ox, oy, oz));
    }
    scaleNonUniform(scaleX: unknown = undefined, scaleY: unknown = undefined): object {
      const source = matrixOf(this, "DOMMatrixReadOnly", "scaleNonUniform");
      const x = optional(scaleX, 1, readOnlyArgument("scaleNonUniform", 1));
      const y = optional(scaleY, 1, readOnlyArgument("scaleNonUniform", 2));
      return copyWith(source, (state) => scaleSelf(state, x, y, 1, 0, 0, 0));
    }
    scale3d(...input: unknown[]): object {
      const source = matrixOf(this, "DOMMatrixReadOnly", "scale3d");
      const [s, ox, oy, oz] = scale3dArguments(input, readOnlyArgument.bind(null, "scale3d"));
      return copyWith(source, (state) => scaleSelf(state, s, s, s, ox, oy, oz));
    }
    rotate(...input: unknown[]): object {
      const source = matrixOf(this, "DOMMatrixReadOnly", "rotate");
      const [x, y, z] = rotateArguments(input, readOnlyArgument.bind(null, "rotate"));
      return copyWith(source, (state) => rotateSelf(state, x, y, z));
    }
    rotateFromVector(x: unknown = undefined, y: unknown = undefined): object {
      const source = matrixOf(this, "DOMMatrixReadOnly", "rotateFromVector");
      const vx = optional(x, 0, readOnlyArgument("rotateFromVector", 1));
      const vy = optional(y, 0, readOnlyArgument("rotateFromVector", 2));
      return copyWith(source, (state) => rotateFromVectorSelf(state, vx, vy));
    }
    rotateAxisAngle(...input: unknown[]): object {
      const source = matrixOf(this, "DOMMatrixReadOnly", "rotateAxisAngle");
      const [x, y, z, angle] = [0, 1, 2, 3].map((i) =>
        optional(input[i], 0, readOnlyArgument("rotateAxisAngle", i + 1)),
      ) as [number, number, number, number];
      return copyWith(source, (state) =>
        postMultiply(state, rotation(x, y, z, angle), x === 0 && y === 0),
      );
    }
    skewX(sx: unknown = undefined): object {
      const source = matrixOf(this, "DOMMatrixReadOnly", "skewX");
      const angle = optional(sx, 0, readOnlyArgument("skewX", 1));
      return copyWith(source, (state) => postMultiply(state, skew(angle, 0), true));
    }
    skewY(sy: unknown = undefined): object {
      const source = matrixOf(this, "DOMMatrixReadOnly", "skewY");
      const angle = optional(sy, 0, readOnlyArgument("skewY", 1));
      return copyWith(source, (state) => postMultiply(state, skew(0, angle), true));
    }
    multiply(other: unknown = undefined): object {
      const source = matrixOf(this, "DOMMatrixReadOnly", "multiply");
      const init = matrixInit(other, readOnlyArgument("multiply", 1));
      return copyWith(source, (state) => postMultiply(state, init.m, init.is2D));
    }
    flipX(): object {
      const source = matrixOf(this, "DOMMatrixReadOnly", "flipX");
      return copyWith(source, (state) => postMultiply(state, scaling(-1, 1, 1), true));
    }
    flipY(): object {
      const source = matrixOf(this, "DOMMatrixReadOnly", "flipY");
      return copyWith(source, (state) => postMultiply(state, scaling(1, -1, 1), true));
    }
    inverse(): object {
      const source = matrixOf(this, "DOMMatrixReadOnly", "inverse");
      return copyWith(source, invertSelf);
    }
    transformPoint(point: unknown = undefined): object {
      const { m } = matrixOf(this, "DOMMatrixReadOnly", "transformPoint");
      return transformPoint(m, pointInit(point, readOnlyArgument("transformPoint", 1)));
    }
    toFloat32Array(): Float32Array {
      return new realm.Float32Array(matrixOf(this, "DOMMatrixReadOnly", "toFloat32Array").m);
    }
    toFloat64Array(): Float64Array {
      return new realm.Float64Array(matrixOf(this, "DOMMatrixReadOnly", "toFloat64Array").m);
    }
    toString(): string {
      const { m, is2D } = matrixOf(this, "DOMMatrixReadOnly", "toString");
      if (!m.every(Number.isFinite))
        throw new DOMException("Cannot serialize a non-finite matrix.", "InvalidStateError");
      if (is2D) return `matrix(${twoD.map((i) => entry(m, i)).join(", ")})`;
      return `matrix3d(${m.join(", ")})`;
    }
    toJSON(): object {
      const { m, is2D } = matrixOf(this, "DOMMatrixReadOnly", "toJSON");
      const [a, b, c, d, e, f] = twoD.map((i) => entry(m, i));
      return newObject({
        a,
        b,
        c,
        d,
        e,
        f,
        ...Object.fromEntries(elementNames.map((name, i) => [name, entry(m, i)])),
        is2D,
        isIdentity: isIdentity(m),
      });
    }
  }

  class DOMMatrix extends DOMMatrixReadOnly {
    static override fromMatrix(other: unknown = undefined): object {
      return makeMatrix(true, matrixInit(other, mutableArgument("fromMatrix", 1)));
    }
    static override fromFloat32Array(array32: unknown): object {
      const context = "Failed to execute 'fromFloat32Array' on 'DOMMatrix'";
      return fromTypedArray(true, array32, "Float32Array", context, arguments.length);
    }
    static override fromFloat64Array(array64: unknown): object {
      const context = "Failed to execute 'fromFloat64Array' on 'DOMMatrix'";
      return fromTypedArray(true, array64, "Float64Array", context, arguments.length);
    }

    multiplySelf(other: unknown = undefined): this {
      const state = matrixOf(this, "DOMMatrix", "multiplySelf");
      const init = matrixInit(other, mutableArgument("multiplySelf", 1));
      postMultiply(state, init.m, init.is2D);
      return this;
    }
    preMultiplySelf(other: unknown = undefined): this {
      const state = matrixOf(this, "DOMMatrix", "preMultiplySelf");
      const init = matrixInit(other, mutableArgument("preMultiplySelf", 1));
      state.is2D &&= init.is2D;
      state.m = multiply(init.m, state.m, state.is2D);
      return this;
    }
    translateSelf(tx: unknown = undefined, ty: unknown = undefined, tz: unknown = undefined): this {
      const state = matrixOf(this, "DOMMatrix", "translateSelf");
      const [x, y, z] = [tx, ty, tz].map((value, i) =>
        optional(value, 0, mutableArgument("translateSelf", i + 1)),
      ) as [number, number, number];
      translateSelf(state, x, y, z);
      return this;
    }
    scaleSelf(...input: unknown[]): this {
      const state = matrixOf(this, "DOMMatrix", "scaleSelf");
      const [x, y, z, ox, oy, oz] = scaleArguments(input, mutableArgument.bind(null, "scaleSelf"));
      scaleSelf(state, x, y, z, ox, oy, oz);
      return this;
    }
    scale3dSelf(...input: unknown[]): this {
      const state = matrixOf(this, "DOMMatrix", "scale3dSelf");
      const [s, ox, oy, oz] = scale3dArguments(input, mutableArgument.bind(null, "scale3dSelf"));
      scaleSelf(state, s, s, s, ox, oy, oz);
      return this;
    }
    rotateSelf(...input: unknown[]): this {
      const state = matrixOf(this, "DOMMatrix", "rotateSelf");
      const [x, y, z] = rotateArguments(input, mutableArgument.bind(null, "rotateSelf"));
      rotateSelf(state, x, y, z);
      return this;
    }
    rotateFromVectorSelf(x: unknown = undefined, y: unknown = undefined): this {
      const state = matrixOf(this, "DOMMatrix", "rotateFromVectorSelf");
      rotateFromVectorSelf(
        state,
        optional(x, 0, mutableArgument("rotateFromVectorSelf", 1)),
        optional(y, 0, mutableArgument("rotateFromVectorSelf", 2)),
      );
      return this;
    }
    rotateAxisAngleSelf(...input: unknown[]): this {
      const state = matrixOf(this, "DOMMatrix", "rotateAxisAngleSelf");
      const [x, y, z, angle] = [0, 1, 2, 3].map((i) =>
        optional(input[i], 0, mutableArgument("rotateAxisAngleSelf", i + 1)),
      ) as [number, number, number, number];
      postMultiply(state, rotation(x, y, z, angle), x === 0 && y === 0);
      return this;
    }
    skewXSelf(sx: unknown = undefined): this {
      const state = matrixOf(this, "DOMMatrix", "skewXSelf");
      postMultiply(state, skew(optional(sx, 0, mutableArgument("skewXSelf", 1)), 0), true);
      return this;
    }
    skewYSelf(sy: unknown = undefined): this {
      const state = matrixOf(this, "DOMMatrix", "skewYSelf");
      postMultiply(state, skew(0, optional(sy, 0, mutableArgument("skewYSelf", 1))), true);
      return this;
    }
    invertSelf(): this {
      invertSelf(matrixOf(this, "DOMMatrix", "invertSelf"));
      return this;
    }
    setMatrixValue(transformList: unknown): this {
      const state = matrixOf(this, "DOMMatrix", "setMatrixValue");
      requireArguments(1, "Failed to execute 'setMatrixValue' on 'DOMMatrix'", arguments.length);
      const parsed = matrixFromString(string(transformList, mutableArgument("setMatrixValue", 1)));
      state.m = parsed.m;
      state.is2D = parsed.is2D;
      return this;
    }
  }

  function isIdentity(m: readonly number[]): boolean {
    return m.every((value, i) => value === identity[i]);
  }
  function scaleArguments(input: readonly unknown[], context: (index: number) => string) {
    const fallbacks = [1, undefined, 1, 0, 0, 0];
    const [x = 1, y, z = 1, ox = 0, oy = 0, oz = 0] = fallbacks.map((fallback, i) =>
      input[i] === undefined ? fallback : double(input[i], context(i + 1)),
    );
    return [x, y, z, ox, oy, oz] as const;
  }
  function scale3dArguments(input: readonly unknown[], context: (index: number) => string) {
    const [s = 1, ox = 0, oy = 0, oz = 0] = [1, 0, 0, 0].map((fallback, i) =>
      optional(input[i], fallback, context(i + 1)),
    );
    return [s, ox, oy, oz] as const;
  }
  function rotateArguments(input: readonly unknown[], context: (index: number) => string) {
    const x = optional(input[0], 0, context(1));
    const y = input[1] === undefined ? undefined : double(input[1], context(2));
    const z = input[2] === undefined ? undefined : double(input[2], context(3));
    return [x, y, z] as const;
  }

  // Web IDL exposes the element setters only on the mutable interface; members keep jsdom's order.
  const accessors: [string, number][] = [
    ...["a", "b", "c", "d", "e", "f"].map((key, i): [string, number] => [key, entry(twoD, i)]),
    ...elementNames.map((key, i): [string, number] => [key, i]),
  ];
  for (const [key, index] of accessors) {
    const holder = {
      get [key](): number {
        return entry(matrixOf(this, "DOMMatrixReadOnly", `get ${key}`).m, index);
      },
    };
    const mutableHolder = {
      get [key](): number {
        return entry(matrixOf(this, "DOMMatrix", `get ${key}`).m, index);
      },
      set [key](value: unknown) {
        const state = matrixOf(this, "DOMMatrix", `set ${key}`);
        const element = double(
          value,
          `Failed to set the '${key}' property on 'DOMMatrix': The provided value`,
        );
        state.m[index] = element;
        if (!twoDIndices.has(index) && element !== identity[index]) state.is2D = false;
      },
    };
    defineMember(DOMMatrixReadOnly.prototype, holder, key);
    defineMember(DOMMatrix.prototype, mutableHolder, key);
  }
  const flags = {
    get is2D(): boolean {
      return matrixOf(this, "DOMMatrixReadOnly", "get is2D").is2D;
    },
    get isIdentity(): boolean {
      return isIdentity(matrixOf(this, "DOMMatrixReadOnly", "get isIdentity").m);
    },
  };
  defineMember(DOMMatrixReadOnly.prototype, flags, "is2D");
  defineMember(DOMMatrixReadOnly.prototype, flags, "isIdentity");

  class DOMPointReadOnly {
    constructor(
      x: unknown = undefined,
      y: unknown = undefined,
      z: unknown = undefined,
      w: unknown = undefined,
    ) {
      const mutable = this instanceof DOMPoint;
      const name = mutable ? "DOMPoint" : "DOMPointReadOnly";
      const [px, py, pz, pw] = [x, y, z, w].map((value, i) =>
        optional(value, i === 3 ? 1 : 0, `Failed to construct '${name}': parameter ${i + 1}`),
      ) as [number, number, number, number];
      points.set(this, { x: px, y: py, z: pz, w: pw, mutable });
    }

    static fromPoint(other: unknown = undefined): object {
      const context = "Failed to execute 'fromPoint' on 'DOMPointReadOnly': parameter 1";
      return makePoint(false, pointInit(other, context));
    }

    matrixTransform(matrix: unknown = undefined): object {
      const point = pointOf(this, "DOMPointReadOnly", "matrixTransform");
      const context = "Failed to execute 'matrixTransform' on 'DOMPointReadOnly': parameter 1";
      return transformPoint(matrixInit(matrix, context).m, point);
    }
    toJSON(): object {
      const { x, y, z, w } = pointOf(this, "DOMPointReadOnly", "toJSON");
      return newObject({ x, y, z, w });
    }
  }

  class DOMPoint extends DOMPointReadOnly {
    static override fromPoint(other: unknown = undefined): object {
      return makePoint(
        true,
        pointInit(other, "Failed to execute 'fromPoint' on 'DOMPoint': parameter 1"),
      );
    }
  }

  for (const key of ["x", "y", "z", "w"] as const) {
    const holder = {
      get [key](): number {
        return pointOf(this, "DOMPointReadOnly", `get ${key}`)[key];
      },
    };
    const mutableHolder = {
      get [key](): number {
        return pointOf(this, "DOMPoint", `get ${key}`)[key];
      },
      set [key](value: unknown) {
        const state = pointOf(this, "DOMPoint", `set ${key}`);
        state[key] = double(
          value,
          `Failed to set the '${key}' property on 'DOMPoint': The provided value`,
        );
      },
    };
    defineMember(DOMPointReadOnly.prototype, holder, key);
    defineMember(DOMPoint.prototype, mutableHolder, key);
  }

  class DOMQuad {
    constructor(
      p1: unknown = undefined,
      p2: unknown = undefined,
      p3: unknown = undefined,
      p4: unknown = undefined,
    ) {
      const [a, b, c, d] = [p1, p2, p3, p4].map((point, i) =>
        makePoint(true, pointInit(point, `Failed to construct 'DOMQuad': parameter ${i + 1}`)),
      ) as [object, object, object, object];
      quads.set(this, [a, b, c, d]);
    }

    static fromRect(other: unknown = undefined): object {
      const { x, y, width, height } = rectInit(
        other,
        "Failed to execute 'fromRect' on 'DOMQuad': parameter 1",
      );
      return makeQuad([
        { x, y },
        { x: x + width, y },
        { x: x + width, y: y + height },
        { x, y: y + height },
      ]);
    }
    static fromQuad(other: unknown = undefined): object {
      const context = "Failed to execute 'fromQuad' on 'DOMQuad': parameter 1";
      const read = dictionary(other, context);
      const corners = ["p1", "p2", "p3", "p4"].map((key) => {
        const point = read(key);
        return point === undefined ? {} : pointInit(point, `${context}'s '${key}' member`);
      });
      return makeQuad(corners);
    }

    getBounds(): object {
      const corners = quadOf(this, "getBounds").map((point) =>
        pointOf(point, "DOMPoint", "getBounds"),
      );
      const xs = corners.map(({ x }) => x);
      const ys = corners.map(({ y }) => y);
      const left = Math.min(...xs);
      const top = Math.min(...ys);
      return new DOMRect(left, top, Math.max(...xs) - left, Math.max(...ys) - top);
    }
    toJSON(): object {
      const [p1, p2, p3, p4] = quadOf(this, "toJSON");
      return newObject({ p1, p2, p3, p4 });
    }
    get p1(): object {
      return quadOf(this, "get p1")[0];
    }
    get p2(): object {
      return quadOf(this, "get p2")[1];
    }
    get p3(): object {
      return quadOf(this, "get p3")[2];
    }
    get p4(): object {
      return quadOf(this, "get p4")[3];
    }
  }
  function makeQuad(corners: readonly Partial<PointInit>[]): object {
    const quad: object = Object.create(DOMQuad.prototype);
    const [a, b, c, d] = [0, 1, 2, 3].map((i) => {
      const { x = 0, y = 0, z = 0, w = 1 } = corners[i] ?? {};
      return makePoint(true, { x, y, z, w });
    }) as [object, object, object, object];
    quads.set(quad, [a, b, c, d]);
    return quad;
  }

  // shortcut: lists are always empty (jsdom lays nothing out), so no indexed-property proxy; add one when a list can hold rects.
  class DOMRectList {
    declare [Symbol.iterator]: () => ArrayIterator<never>;
    constructor() {
      throw new RealmTypeError("Illegal constructor");
    }
    item(index: unknown): null {
      if (!rectLists.has(this)) throw brandError("item", "DOMRectList");
      requireArguments(1, "Failed to execute 'item' on 'DOMRectList'", arguments.length);
      double(index, "Failed to execute 'item' on 'DOMRectList': parameter 1");
      return null;
    }
    get length(): number {
      if (!rectLists.has(this)) throw brandError("get length", "DOMRectList");
      return 0;
    }
  }
  const interfaces = {
    DOMMatrixReadOnly,
    DOMMatrix,
    DOMPointReadOnly,
    DOMPoint,
    DOMQuad,
    DOMRectList,
  };
  for (const [name, constructor] of Object.entries(interfaces)) {
    Object.defineProperty(constructor.prototype, Symbol.toStringTag, {
      value: name,
      configurable: true,
    });
    for (const key of Object.getOwnPropertyNames(constructor))
      if (key.startsWith("from")) Object.defineProperty(constructor, key, { enumerable: true });
  }
  Object.defineProperty(DOMRectList.prototype, Symbol.iterator, {
    value: realm.Array.prototype[Symbol.iterator],
    writable: true,
    configurable: true,
  });
  // As in jsdom, the interface objects and prototypes stay host objects even in a script realm.
  return interfaces;
}

/** Defines `key` from `holder` on `prototype` as an enumerable WebIDL attribute. */
function defineMember(prototype: object, holder: object, key: string): void {
  const descriptor = Object.getOwnPropertyDescriptor(holder, key);
  if (descriptor) Object.defineProperty(prototype, key, { ...descriptor, enumerable: true });
}
