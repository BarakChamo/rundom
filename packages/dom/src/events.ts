// Owns event dispatch state and listener delivery for each Window.
import { Blob } from "node:buffer";
import { addAbortListener } from "node:events";
import { types } from "node:util";
import { reportCallbackException } from "./script-realm.js";

type Options =
  | boolean
  | { capture?: boolean; once?: boolean; passive?: boolean; signal?: AbortSignal };
function listenerOptions(options: Options | undefined): Exclude<Options, boolean> | undefined {
  return options !== null && (typeof options === "object" || typeof options === "function")
    ? options
    : undefined;
}

type Entry = {
  type: string;
  listener: object;
  once: boolean;
  passive: boolean;
  signal: AbortSignal | undefined;
  removed: boolean;
  abortCleanup?: Disposable;
  reportError: ((cause: unknown) => void) | undefined;
  /** Where this registration keeps its target alive; see `retainWhileListening`. */
  retainedBy?: Map<object, object>;
};

// Targets that their `change` registrations keep alive, with the map that holds them.
const retainedTargets = new WeakMap<object, Map<object, object>>();

/**
 * While `holds` is above zero, removal only marks entries and counts them in `removed`;
 * the last release compacts, so a dispatch never splices once per removed listener.
 */
type ListenerList = { entries: Entry[]; shared: boolean; holds: number; removed: number };

// Dispatch keeps the current array, so the next edit must leave that snapshot intact.
function writableEntries(list: ListenerList): Entry[] {
  if (list.shared) {
    list.entries = list.entries.slice();
    list.shared = false;
  }
  return list.entries;
}

function signalAborted(signal: AbortSignal): boolean {
  return Reflect.get(AbortSignal.prototype, "aborted", signal);
}

// Live entries per event type across every Window. A target collected with live entries leaves
// its count raised, so a zero is exact and anything else only means "maybe".
const typeListenerCounts = new Map<string, number>();

function removeEntry(list: ListenerList, entry: Entry): void {
  if (entry.removed) return;
  entry.removed = true;
  typeListenerCounts.set(entry.type, (typeListenerCounts.get(entry.type) ?? 1) - 1);
  if (list.holds) list.removed++;
  else {
    const index = list.entries.indexOf(entry);
    if (index !== -1) writableEntries(list).splice(index, 1);
  }
  entry.retainedBy?.delete(entry);
  if (entry.abortCleanup) {
    entry.abortCleanup[Symbol.dispose]();
    delete entry.abortCleanup;
  } else if (entry.signal) {
    // A removed listener must not stay reachable from its signal's pending abort steps.
    const steps = abortSteps.get(entry.signal);
    const index = steps ? steps.findIndex((step) => step[1] === entry) : -1;
    if (index !== -1) steps?.splice(index, 1);
  }
}

function releaseList(list: ListenerList): void {
  if (--list.holds || !list.removed) return;
  list.entries = list.entries.filter((entry) => !entry.removed);
  list.shared = false;
  list.removed = 0;
}

function hasEntries(list: ListenerList | undefined): boolean {
  return list !== undefined && list.entries.length > list.removed;
}

// Listener removals owed to each signal of a Window's AbortSignal class, in registration order.
// That class's dispatchEvent runs them when Node fires the trusted abort, before any abort listener.
const abortSteps = new WeakMap<object, [ListenerList, Entry][]>();
const steppedSignalPrototypes = new WeakSet<object>();

function watchAbort(signal: AbortSignal, listeners: ListenerList, entry: Entry): void {
  if (steppedSignalPrototypes.has(Object.getPrototypeOf(signal))) {
    const steps = abortSteps.get(signal);
    if (steps) steps.push([listeners, entry]);
    else abortSteps.set(signal, [[listeners, entry]]);
    return;
  }
  // A signal from Node's own AbortController has no such dispatchEvent.
  const list = new WeakRef(listeners);
  const reference = new WeakRef(entry);
  entry.abortCleanup = addAbortListener(signal, () => {
    const currentList = list.deref();
    const currentEntry = reference.deref();
    if (currentList && currentEntry && signalAborted(signal))
      removeEntry(currentList, currentEntry);
  });
}

function runAbortSteps(signal: object): void {
  const steps = abortSteps.get(signal);
  if (!steps) return;
  abortSteps.delete(signal);
  for (const [list, entry] of steps) removeEntry(list, entry);
}

type DispatchState = {
  target: object | null;
  current: object | null;
  path: readonly object[];
  closedMembership: Map<object, object[]> | undefined;
  relatedTarget: object | null | undefined;
  phase: number;
  stopped: boolean;
  immediate: boolean;
  passive: boolean;
};

const emptyPath: readonly object[] = Object.freeze([]);

// DOM wrappers keep their identity when adopted, so dispatch records follow the objects.
const parent = new WeakMap<object, object>();
const shadowParents = new WeakMap<object, { host: object; closed: boolean }>();
// False until any Window links a shadow root; until then no path crosses or ends at a boundary.
let hasShadowParents = false;
type ListenerPhases = { capture?: ListenerList; bubble?: ListenerList };
const listeners = new WeakMap<object, Map<string, ListenerPhases>>();
type EventRecord = {
  type: string;
  bubbles: boolean;
  cancelable: boolean;
  composed: boolean;
  state: DispatchState | null;
  timestamp: number;
  trust: boolean | undefined;
  canceled: boolean;
  /** An event can be stopped before it has ever acquired dispatch state. */
  stoppedEarly: boolean;
  /** Set by legacy document.createEvent until initEvent runs. */
  uninitialized: boolean;
  /** Present for MouseEvent and its subclasses; a click with mouse data runs activation. */
  mouse: MouseData | undefined;
  related: object | undefined;
  /** UIEvent's number or CustomEvent's any; `kind` says which interface wrote it. */
  detail: unknown;
  view: object | null;
  which: number;
  modifiers: Set<string> | undefined;
  pointer: PointerData | undefined;
  /** Interface brand bits (`uiKind` and friends), since the record replaces per-class private fields. */
  kind: number;
};

type MouseData = Record<
  "screenX" | "screenY" | "clientX" | "clientY" | "movementX" | "movementY" | "button" | "buttons",
  number
>;
type PointerData = {
  pointerId: number;
  width: number;
  height: number;
  pressure: number;
  tangentialPressure: number;
  tiltX: number | undefined;
  tiltY: number | undefined;
  twist: number;
  altitudeAngle: number | undefined;
  azimuthAngle: number | undefined;
  pointerType: string;
  isPrimary: boolean;
  persistentDeviceId: number;
  coalescedEvents: object[];
  predictedEvents: object[];
};

const uiKind = 1;
const mouseKind = 2;
const pointerKind = 4;
const customKind = 8;
const focusKind = 16;

// Every Window's events share this one creator, so the record keeps one hidden class however many
// Windows a process runs (per-Window private fields gave each Window its own shapes).
function newEventRecord(
  type: string,
  init: { bubbles?: boolean; cancelable?: boolean; composed?: boolean } | undefined,
  timestamp: number,
): EventRecord {
  return {
    type,
    bubbles: Boolean(init?.bubbles),
    cancelable: Boolean(init?.cancelable),
    composed: Boolean(init?.composed),
    state: null,
    timestamp,
    trust: undefined,
    canceled: false,
    stoppedEarly: false,
    uninitialized: false,
    mouse: undefined,
    related: undefined,
    detail: null,
    view: null,
    which: 0,
    modifiers: undefined,
    pointer: undefined,
    kind: 0,
  };
}

/** Returns its argument from `new`, so a subclass can add private fields to an existing object. */
class Identity {
  constructor(target: object) {
    return target;
  }
}

// Captured at load: an environment may publish a Window's Event over the global before the abort interfaces are first built.
const NativeSignal = globalThis.AbortSignal;
const NativeController = globalThis.AbortController;
const NativeEvent = globalThis.Event;

// One module-level private slot brands events from every Window, so cross-realm borrowing and
// adoption keep working; a private field is far cheaper to add and read than a WeakMap entry.
class EventSlot extends Identity {
  readonly #record: EventRecord;
  constructor(target: object, record: EventRecord) {
    super(target);
    this.#record = record;
  }
  /** A direct private read: V8 throws the TypeError for any receiver without the brand. */
  static get(value: unknown): EventRecord {
    return (value as EventSlot).#record;
  }
  static read(value: unknown): EventRecord | undefined {
    return typeof value === "object" && value !== null && #record in value
      ? value.#record
      : undefined;
  }
}

/** Shared brands survive cross-realm borrowing and adoption; missing metadata is an invalid receiver. */
function eventRecord(event: unknown): EventRecord {
  return EventSlot.get(event);
}

function mouseOf(event: unknown): MouseData {
  const mouse = EventSlot.get(event).mouse;
  if (!mouse) throw new TypeError("Illegal invocation");
  return mouse;
}

function pointerOf(event: unknown): PointerData {
  const pointer = EventSlot.get(event).pointer;
  if (!pointer) throw new TypeError("Illegal invocation");
  return pointer;
}

/** The record of an event that implements the interface whose brand bit is `kind`. */
function kindRecord(event: unknown, kind: number): EventRecord {
  const record = EventSlot.get(event);
  if ((record.kind & kind) === 0) throw new TypeError("Illegal invocation");
  return record;
}

/**
 * True when dispatching an event with this record and type would read no event path: no listener of
 * the type exists anywhere, no shadow root was ever linked, there is no related target and it is
 * not a mouse click (which runs activation behaviour).
 */
function pathUnobserved(record: EventRecord, type: string): boolean {
  return (
    !record.related &&
    !hasShadowParents &&
    !typeListenerCounts.get(type) &&
    !(type === "click" && record.mouse)
  );
}

function eventCanceled(event: object): boolean {
  return eventRecord(event).canceled;
}

function shadowRootFor(target: object): object | undefined {
  for (let node: object | undefined = target; node; node = parent.get(node)) {
    if (shadowParents.has(node)) return node;
  }
  return undefined;
}

function closedRootsFor(target: object): object[] {
  const roots: object[] = [];
  for (let root = shadowRootFor(target); root;) {
    const boundary = shadowParents.get(root);
    if (!boundary) break;
    if (boundary.closed) roots.push(root);
    root = shadowRootFor(boundary.host);
  }
  return roots;
}

/** Retargets `target` to the outermost host when there is no node to retarget `against`. */
export function retarget(target: object, against: object | undefined): object {
  let candidate = target;
  for (;;) {
    const root = shadowRootFor(candidate);
    const boundary = root && shadowParents.get(root);
    if (!boundary) return candidate;
    for (
      let node: object | undefined = against;
      node;
      node = parent.get(node) ?? shadowParents.get(node)?.host
    ) {
      if (node === root) return candidate;
    }
    candidate = boundary.host;
  }
}

function setRelatedTarget(event: object, target: object | null): void {
  eventRecord(event).related = target ?? undefined;
}

type EventContext = { current: object | undefined };
const eventContexts = new WeakMap<object, EventContext>();

function bindEventContext(target: object): void {
  if (eventContexts.has(target)) return;
  for (
    let prototype: object | null = Object.getPrototypeOf(target);
    prototype;
    prototype = Object.getPrototypeOf(prototype)
  ) {
    const context = eventContexts.get(prototype);
    if (context) {
      eventContexts.set(target, context);
      return;
    }
  }
}

const legacyTargets = new WeakMap<object, object>();
// A false entry is a trusted dispatch that has been prepared but has yet to start.

const beforeUnloadStates = new WeakMap<object, { value: string; cancel: () => void }>();

/** Applies the nullable DOMString result of an onbeforeunload handler. */
export function applyBeforeUnloadResult(event: object, result: unknown): void {
  if (result == null) return;
  const value = `${result}`;
  const state = beforeUnloadStates.get(event);
  if (!state) return;
  state.cancel();
  if (state.value === "") state.value = value;
}

function beforeUnloadState(event: object) {
  const state = beforeUnloadStates.get(event);
  if (!state) throw new TypeError("Expected a BeforeUnloadEvent");
  return state;
}

const phaseDescriptors: PropertyDescriptorMap = {
  NONE: { value: 0, enumerable: true },
  CAPTURING_PHASE: { value: 1, enumerable: true },
  AT_TARGET: { value: 2, enumerable: true },
  BUBBLING_PHASE: { value: 3, enumerable: true },
};

const keyLocationDescriptors: PropertyDescriptorMap = {
  DOM_KEY_LOCATION_STANDARD: { value: 0, enumerable: true },
  DOM_KEY_LOCATION_LEFT: { value: 1, enumerable: true },
  DOM_KEY_LOCATION_RIGHT: { value: 2, enumerable: true },
  DOM_KEY_LOCATION_NUMPAD: { value: 3, enumerable: true },
};

const wheelModeDescriptors: PropertyDescriptorMap = {
  DOM_DELTA_PIXEL: { value: 0, enumerable: true },
  DOM_DELTA_LINE: { value: 1, enumerable: true },
  DOM_DELTA_PAGE: { value: 2, enumerable: true },
};

const modifierNames = [
  "AltGraph",
  "CapsLock",
  "Fn",
  "FnLock",
  "Hyper",
  "NumLock",
  "ScrollLock",
  "Super",
  "Symbol",
  "SymbolLock",
] as const;
type ModifierOptions = {
  ctrlKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
} & Partial<Record<`modifier${(typeof modifierNames)[number]}`, boolean>>;

const extendedModifierOptions = modifierNames.map((name) => ({
  name,
  option: `modifier${name}` as const,
}));

function modifierState(init?: ModifierOptions): Set<string> | undefined {
  if (!init) return undefined;
  let active = updateModifiers(undefined, init);
  for (const { name, option } of extendedModifierOptions) {
    if (init[option]) (active ??= new Set()).add(name);
  }
  return active;
}

function updateModifiers(
  state: Set<string> | undefined,
  basic: ModifierOptions,
): Set<string> | undefined {
  state?.delete("Control");
  state?.delete("Shift");
  state?.delete("Alt");
  state?.delete("Meta");
  if (basic.ctrlKey) (state ??= new Set()).add("Control");
  if (basic.shiftKey) (state ??= new Set()).add("Shift");
  if (basic.altKey) (state ??= new Set()).add("Alt");
  if (basic.metaKey) (state ??= new Set()).add("Meta");
  return state;
}

function finiteNumber(value: number | undefined, fallback = 0): number {
  const result = value === undefined ? fallback : Number(value);
  if (!Number.isFinite(result)) throw new TypeError("Event coordinates must be finite");
  return result;
}

/** Creates a Window's Event and EventTarget interfaces over shared dispatch records. */
export function createEvents(
  eventTime: () => number,
  reportError?: (cause: unknown) => void,
  Exception: typeof DOMException = DOMException,
  activation?: (
    path: readonly object[],
    event: { readonly bubbles: boolean; readonly offsetX: number; readonly offsetY: number },
  ) => ((canceled: boolean) => void) | undefined,
  assignedSlot?: (target: object) => object | undefined,
  isDefaultPassiveTarget?: (target: object) => boolean,
  isWindow?: (target: object) => boolean,
  defaultTarget?: () => object,
  typeError: (message: string) => TypeError = (message) => new TypeError(message),
  isNode?: (target: object) => boolean,
) {
  type Listener = ((event: Event) => void) | { handleEvent(event: Event): void };
  const eventContext: EventContext = { current: undefined };

  const trustGetter = {
    get isTrusted(): boolean {
      return eventRecord(this).trust === true;
    },
  };
  const trustGet = Object.getOwnPropertyDescriptor(trustGetter, "isTrusted")?.get;
  if (!trustGet) throw new Error("The isTrusted getter must exist");
  // Omitted set/configurable default to undefined/false; the smaller descriptor converts faster.
  const trustDescriptor = { get: trustGet, enumerable: true };

  let cancelBeforeUnload: (event: Event) => void;
  class Event {
    declare readonly isTrusted: boolean;
    declare static readonly NONE: 0;
    declare static readonly CAPTURING_PHASE: 1;
    declare static readonly AT_TARGET: 2;
    declare static readonly BUBBLING_PHASE: 3;
    declare readonly NONE: 0;
    declare readonly CAPTURING_PHASE: 1;
    declare readonly AT_TARGET: 2;
    declare readonly BUBBLING_PHASE: 3;

    static {
      cancelBeforeUnload = (event) => {
        eventRecord(event).canceled = true;
      };
      Object.defineProperties(this, phaseDescriptors);
      Object.defineProperties(this.prototype, phaseDescriptors);
    }

    constructor(
      type: string,
      init: { bubbles?: boolean; cancelable?: boolean; composed?: boolean } | undefined = undefined,
    ) {
      if (arguments.length === 0) throw new TypeError("Event requires a type");
      new EventSlot(this, newEventRecord(String(type), init, eventTime()));
      Object.defineProperty(this, "isTrusted", trustDescriptor);
    }
    initEvent(type: string, bubbles = false, cancelable = false): void {
      if (arguments.length < 1) throw new TypeError("An event type is required");
      const name = String(type);
      const record = eventRecord(this);
      if (record.state?.current) return;
      record.type = name;
      record.bubbles = Boolean(bubbles);
      record.cancelable = Boolean(cancelable);
      record.canceled = false;
      record.trust = undefined;
      record.state = null;
      record.stoppedEarly = false;
      record.uninitialized = false;
    }
    get [Symbol.toStringTag](): string {
      return "Event";
    }
    get type(): string {
      return eventRecord(this).type;
    }
    get bubbles(): boolean {
      return eventRecord(this).bubbles;
    }
    get cancelable(): boolean {
      return eventRecord(this).cancelable;
    }
    get composed(): boolean {
      return eventRecord(this).composed;
    }
    get defaultPrevented(): boolean {
      return eventCanceled(this);
    }
    get timeStamp(): number {
      return eventRecord(this).timestamp;
    }
    get returnValue(): boolean | string {
      return !eventCanceled(this);
    }
    set returnValue(value: boolean | string) {
      if (!value) this.preventDefault();
    }

    get target(): EventTarget | null {
      return (eventRecord(this).state?.target as EventTarget | undefined) ?? null;
    }
    get currentTarget(): EventTarget | null {
      return (eventRecord(this).state?.current as EventTarget | undefined) ?? null;
    }
    get srcElement(): EventTarget | null {
      return (eventRecord(this).state?.target as EventTarget | undefined) ?? null;
    }
    get eventPhase(): number {
      return eventRecord(this).state?.phase ?? 0;
    }
    composedPath(): EventTarget[] {
      const state = eventRecord(this).state;
      if (!state?.current) return [];
      const membership = state.closedMembership;
      if (!membership) return state.path.slice() as EventTarget[];
      const visibleRoots = membership.get(state.current);
      return state.path.filter(
        (item) => membership.get(item)?.every((root) => visibleRoots?.includes(root)) ?? true,
      ) as EventTarget[];
    }
    stopPropagation(): void {
      const record = eventRecord(this);
      if (record.state) record.state.stopped = true;
      else record.stoppedEarly = true;
    }
    stopImmediatePropagation(): void {
      const record = eventRecord(this);
      if (record.state) record.state.immediate = record.state.stopped = true;
      else record.stoppedEarly = true;
    }
    get cancelBubble(): boolean {
      const record = eventRecord(this);
      return record.state?.stopped ?? record.stoppedEarly;
    }
    set cancelBubble(value: boolean) {
      if (value) this.stopPropagation();
    }
    preventDefault(): void {
      const record = eventRecord(this);
      if (record.cancelable && !record.state?.passive) record.canceled = true;
    }
  }

  type EventInit = { bubbles?: boolean; cancelable?: boolean; composed?: boolean };
  const eventConstructionKey = Symbol("event construction");

  class CloseEvent extends Event {
    readonly #wasClean: boolean;
    readonly #code: number;
    readonly #reason: string;
    constructor(
      type: string,
      init:
        | (EventInit & { wasClean?: boolean; code?: number; reason?: string })
        | undefined = undefined,
    ) {
      if (arguments.length < 1) throw new TypeError("An event type is required");
      const eventType = `${type}`;
      validateEventDictionary(init);
      super(eventType, init);
      this.#code = +(init?.code ?? 0) & 0xffff;
      const reason = init?.reason;
      this.#reason = reason === undefined ? "" : `${reason}`.toWellFormed();
      this.#wasClean = Boolean(init?.wasClean);
    }
    get code(): number {
      return this.#code;
    }
    get reason(): string {
      return this.#reason;
    }
    get wasClean(): boolean {
      return this.#wasClean;
    }
    override get [Symbol.toStringTag](): string {
      return "CloseEvent";
    }
  }

  class TransitionEvent extends Event {
    readonly #elapsedTime: number;
    readonly #propertyName: string;
    readonly #pseudoElement: string;
    constructor(
      type: string,
      init:
        | (EventInit & { elapsedTime?: number; propertyName?: string; pseudoElement?: string })
        | undefined = undefined,
    ) {
      if (arguments.length < 1) throw new TypeError("An event type is required");
      const eventType = `${type}`;
      validateEventDictionary(init);
      super(eventType, init);
      const elapsedTime = +(init?.elapsedTime ?? 0);
      if (!Number.isFinite(elapsedTime))
        throw new TypeError("Transition elapsedTime must be finite");
      this.#elapsedTime = elapsedTime;
      const propertyName = init?.propertyName;
      this.#propertyName = propertyName === undefined ? "" : `${propertyName}`;
      const pseudoElement = init?.pseudoElement;
      this.#pseudoElement = pseudoElement === undefined ? "" : `${pseudoElement}`;
    }
    get elapsedTime(): number {
      return this.#elapsedTime;
    }
    get propertyName(): string {
      return this.#propertyName;
    }
    get pseudoElement(): string {
      return this.#pseudoElement;
    }
    override get [Symbol.toStringTag](): string {
      return "TransitionEvent";
    }
  }

  class PageTransitionEvent extends Event {
    readonly #persisted: boolean;
    constructor(type: string, init: (EventInit & { persisted?: boolean }) | undefined = undefined) {
      if (arguments.length < 1) throw new TypeError("An event type is required");
      const eventType = `${type}`;
      validateEventDictionary(init);
      super(eventType, init);
      this.#persisted = Boolean(init?.persisted);
    }
    get persisted(): boolean {
      return this.#persisted;
    }
    override get [Symbol.toStringTag](): string {
      return "PageTransitionEvent";
    }
  }

  class BlobEvent extends Event {
    readonly #data: Blob;
    readonly #timecode: number;
    constructor(type: string, init: EventInit & { data: Blob; timecode?: number }) {
      if (arguments.length < 2) throw new TypeError("A BlobEvent type and dictionary are required");
      const eventType = `${type}`;
      validateEventDictionary(init);
      super(eventType, init);
      const data = init?.data;
      if (!(data instanceof Blob)) throw new TypeError("BlobEvent data must be a Blob");
      // The native getter rejects objects that merely inherit Blob.prototype.
      Reflect.get(Blob.prototype, "size", data);
      this.#data = data;
      const timecode = init.timecode;
      this.#timecode = timecode === undefined ? NaN : +timecode;
      if (timecode !== undefined && !Number.isFinite(this.#timecode))
        throw new TypeError("BlobEvent timecode must be finite");
    }
    get data(): Blob {
      return this.#data;
    }
    get timecode(): number {
      return this.#timecode;
    }
    override get [Symbol.toStringTag](): string {
      return "BlobEvent";
    }
  }

  class PromiseRejectionEvent extends Event {
    readonly #promise: object;
    readonly #reason: unknown;
    constructor(type: string, init: EventInit & { promise: object; reason?: unknown }) {
      if (arguments.length < 2)
        throw new TypeError("A PromiseRejectionEvent type and dictionary are required");
      const eventType = `${type}`;
      validateEventDictionary(init);
      super(eventType, init);
      const promise = init?.promise;
      if (promise == null || (typeof promise !== "object" && typeof promise !== "function"))
        throw new TypeError("PromiseRejectionEvent promise must be an object");
      this.#promise = promise;
      this.#reason = init.reason;
    }
    get promise(): object {
      return this.#promise;
    }
    get reason(): unknown {
      return this.#reason;
    }
    override get [Symbol.toStringTag](): string {
      return "PromiseRejectionEvent";
    }
  }

  class BeforeUnloadEvent extends Event {
    constructor(key: symbol, type: string) {
      if (key !== eventConstructionKey) throw new TypeError("Illegal constructor");
      super(type);
      beforeUnloadStates.set(this, { value: "", cancel: () => cancelBeforeUnload(this) });
    }
    override get returnValue(): string {
      return beforeUnloadState(this).value;
    }
    override set returnValue(value: string) {
      beforeUnloadState(this).value = `${value}`;
    }
    override get [Symbol.toStringTag](): string {
      return "BeforeUnloadEvent";
    }
  }

  type AccelerationInit = { x?: number | null; y?: number | null; z?: number | null };
  type RotationInit = { alpha?: number | null; beta?: number | null; gamma?: number | null };

  function nullableReading(value: number | null | undefined): number | null {
    return value == null ? null : finiteNumber(value);
  }

  function validateEventDictionary(value: unknown): void {
    if (value != null && typeof value !== "object" && typeof value !== "function")
      throw new TypeError("Event initialization options must be an object");
  }

  class DeviceMotionEventAcceleration {
    readonly #x: number | null;
    readonly #y: number | null;
    readonly #z: number | null;
    constructor(key: symbol, init: AccelerationInit | null) {
      if (key !== eventConstructionKey) throw new TypeError("Illegal constructor");
      validateEventDictionary(init);
      this.#x = nullableReading(init?.x);
      this.#y = nullableReading(init?.y);
      this.#z = nullableReading(init?.z);
    }
    get x() {
      return this.#x;
    }
    get y() {
      return this.#y;
    }
    get z() {
      return this.#z;
    }
    get [Symbol.toStringTag](): string {
      return "DeviceMotionEventAcceleration";
    }
  }

  class DeviceMotionEventRotationRate {
    readonly #alpha: number | null;
    readonly #beta: number | null;
    readonly #gamma: number | null;
    constructor(key: symbol, init: RotationInit | null) {
      if (key !== eventConstructionKey) throw new TypeError("Illegal constructor");
      validateEventDictionary(init);
      this.#alpha = nullableReading(init?.alpha);
      this.#beta = nullableReading(init?.beta);
      this.#gamma = nullableReading(init?.gamma);
    }
    get alpha() {
      return this.#alpha;
    }
    get beta() {
      return this.#beta;
    }
    get gamma() {
      return this.#gamma;
    }
    get [Symbol.toStringTag](): string {
      return "DeviceMotionEventRotationRate";
    }
  }

  class DeviceMotionEvent extends Event {
    readonly #acceleration;
    readonly #accelerationIncludingGravity;
    readonly #rotationRate;
    readonly #interval;

    constructor(
      type: string,
      init:
        | (EventInit & {
            acceleration?: AccelerationInit | null;
            accelerationIncludingGravity?: AccelerationInit | null;
            rotationRate?: RotationInit | null;
            interval?: number;
          })
        | undefined = undefined,
    ) {
      if (arguments.length < 1) throw new TypeError("An event type is required");
      validateEventDictionary(init);
      super(type, init);
      const acceleration = init?.acceleration;
      const gravity = init?.accelerationIncludingGravity;
      const rotation = init?.rotationRate;
      this.#acceleration =
        acceleration === undefined
          ? null
          : new DeviceMotionEventAcceleration(eventConstructionKey, acceleration);
      this.#accelerationIncludingGravity =
        gravity === undefined
          ? null
          : new DeviceMotionEventAcceleration(eventConstructionKey, gravity);
      this.#rotationRate =
        rotation === undefined
          ? null
          : new DeviceMotionEventRotationRate(eventConstructionKey, rotation);
      this.#interval = finiteNumber(init?.interval);
    }

    get acceleration() {
      return this.#acceleration;
    }
    get accelerationIncludingGravity() {
      return this.#accelerationIncludingGravity;
    }
    get rotationRate() {
      return this.#rotationRate;
    }
    get interval() {
      return this.#interval;
    }
    override get [Symbol.toStringTag](): string {
      return "DeviceMotionEvent";
    }
  }

  class DeviceOrientationEvent extends Event {
    readonly #alpha;
    readonly #beta;
    readonly #gamma;
    readonly #absolute;

    constructor(
      type: string,
      init: (EventInit & RotationInit & { absolute?: boolean }) | undefined = undefined,
    ) {
      if (arguments.length < 1) throw new TypeError("An event type is required");
      validateEventDictionary(init);
      super(type, init);
      this.#alpha = nullableReading(init?.alpha);
      this.#beta = nullableReading(init?.beta);
      this.#gamma = nullableReading(init?.gamma);
      this.#absolute = Boolean(init?.absolute);
    }

    get alpha() {
      return this.#alpha;
    }
    get beta() {
      return this.#beta;
    }
    get gamma() {
      return this.#gamma;
    }
    get absolute() {
      return this.#absolute;
    }
    override get [Symbol.toStringTag](): string {
      return "DeviceOrientationEvent";
    }
  }

  type UIEventInit = EventInit & { detail?: number; view?: object | null; which?: number };

  class CustomEvent extends Event {
    constructor(type: string, init: (EventInit & { detail?: unknown }) | undefined = undefined) {
      if (arguments.length < 1) throw new TypeError("An event type is required");
      super(type, init);
      const record = eventRecord(this);
      record.detail = init?.detail ?? null;
      record.kind = customKind;
    }
    get detail(): unknown {
      return kindRecord(this, customKind).detail;
    }
    initCustomEvent(
      type: string,
      bubbles = false,
      cancelable = false,
      detail: unknown = null,
    ): void {
      if (arguments.length < 1) throw new TypeError("An event type is required");
      const record = kindRecord(this, customKind);
      if (record.state?.current) return;
      super.initEvent(type, bubbles, cancelable);
      record.detail = detail;
    }
    override get [Symbol.toStringTag](): string {
      return "CustomEvent";
    }
  }

  class UIEvent extends Event {
    constructor(type: string, init: UIEventInit | undefined = undefined) {
      if (arguments.length < 1) throw new TypeError("An event type is required");
      validateEventDictionary(init);
      super(type, init);
      const record = eventRecord(this);
      record.kind = uiKind;
      record.detail = Number(init?.detail) | 0;
      const view = (record.view = init?.view ?? null);
      if (view !== null && !isWindow?.(view)) throw new TypeError("Event view must be a Window");
      record.which = Number(init?.which) >>> 0;
    }
    get detail(): number {
      return kindRecord(this, uiKind).detail as number;
    }
    get view(): object | null {
      return kindRecord(this, uiKind).view;
    }
    get which(): number {
      return kindRecord(this, uiKind).which;
    }
    initUIEvent(
      type: string,
      bubbles = false,
      cancelable = false,
      view: object | null = null,
      detail = 0,
    ): void {
      if (arguments.length < 1) throw new TypeError("An event type is required");
      if (view !== null && !isWindow?.(view)) throw new TypeError("Event view must be a Window");
      const record = kindRecord(this, uiKind);
      if (record.state?.current) return;
      super.initEvent(type, bubbles, cancelable);
      record.view = view;
      record.detail = Number(detail) | 0;
    }
    override get [Symbol.toStringTag](): string {
      return "UIEvent";
    }
  }

  function relatedTargetOf(record: EventRecord): EventTarget | null {
    const state = record.state;
    return (
      (state?.relatedTarget === undefined
        ? (record.related as EventTarget | undefined)
        : (state.relatedTarget as EventTarget | null)) ?? null
    );
  }

  class FocusEvent extends UIEvent {
    constructor(
      type: string,
      init: (UIEventInit & { relatedTarget?: EventTarget | null }) | undefined = undefined,
    ) {
      if (arguments.length < 1) throw new TypeError("An event type is required");
      super(type, init);
      const record = eventRecord(this);
      record.related = init?.relatedTarget ?? undefined;
      record.kind = uiKind | focusKind;
    }
    get relatedTarget(): EventTarget | null {
      return relatedTargetOf(kindRecord(this, focusKind));
    }
    override get [Symbol.toStringTag](): string {
      return "FocusEvent";
    }
  }

  type MouseEventInit = UIEventInit &
    ModifierOptions &
    Partial<
      Record<
        | "screenX"
        | "screenY"
        | "clientX"
        | "clientY"
        | "movementX"
        | "movementY"
        | "button"
        | "buttons",
        number
      >
    > & { relatedTarget?: EventTarget | null };

  function mouseData(init?: MouseEventInit): MouseData {
    return {
      screenX: finiteNumber(init?.screenX),
      screenY: finiteNumber(init?.screenY),
      clientX: finiteNumber(init?.clientX),
      clientY: finiteNumber(init?.clientY),
      movementX: finiteNumber(init?.movementX),
      movementY: finiteNumber(init?.movementY),
      button: (Number(init?.button) << 16) >> 16,
      buttons: Number(init?.buttons) & 0xffff,
    };
  }

  class MouseEvent extends UIEvent {
    constructor(type: string, init: MouseEventInit | undefined = undefined) {
      if (arguments.length < 1) throw new TypeError("An event type is required");
      super(type, init);
      const record = eventRecord(this);
      record.mouse = mouseData(init);
      record.related = init?.relatedTarget ?? undefined;
      record.modifiers = modifierState(init);
      record.kind = uiKind | mouseKind;
    }
    get screenX() {
      return mouseOf(this).screenX;
    }
    get screenY() {
      return mouseOf(this).screenY;
    }
    get clientX() {
      return mouseOf(this).clientX;
    }
    get clientY() {
      return mouseOf(this).clientY;
    }
    get movementX() {
      return mouseOf(this).movementX;
    }
    get movementY() {
      return mouseOf(this).movementY;
    }
    get button() {
      return mouseOf(this).button;
    }
    get buttons() {
      return mouseOf(this).buttons;
    }
    get relatedTarget() {
      return relatedTargetOf(kindRecord(this, mouseKind));
    }
    get ctrlKey(): boolean {
      return kindRecord(this, mouseKind).modifiers?.has("Control") ?? false;
    }
    get shiftKey(): boolean {
      return kindRecord(this, mouseKind).modifiers?.has("Shift") ?? false;
    }
    get altKey(): boolean {
      return kindRecord(this, mouseKind).modifiers?.has("Alt") ?? false;
    }
    get metaKey(): boolean {
      return kindRecord(this, mouseKind).modifiers?.has("Meta") ?? false;
    }
    getModifierState(key: string): boolean {
      if (arguments.length < 1) throw new TypeError("A modifier key is required");
      const record = kindRecord(this, mouseKind);
      return record.modifiers?.has(String(key)) ?? false;
    }
    get x(): number {
      return this.clientX;
    }
    get y(): number {
      return this.clientY;
    }
    get pageX(): number {
      return this.clientX;
    }
    get pageY(): number {
      return this.clientY;
    }
    get offsetX(): number {
      return this.pageX;
    }
    get offsetY(): number {
      return this.pageY;
    }
    initMouseEvent(
      type: string,
      bubbles = false,
      cancelable = false,
      view: object | null = null,
      detail = 0,
      screenX = 0,
      screenY = 0,
      clientX = 0,
      clientY = 0,
      ctrlKey = false,
      altKey = false,
      shiftKey = false,
      metaKey = false,
      button = 0,
      relatedTarget: EventTarget | null = null,
    ): void {
      if (arguments.length < 1) throw new TypeError("An event type is required");
      const data = mouseData({
        screenX: +screenX >> 0,
        screenY: +screenY >> 0,
        clientX: +clientX >> 0,
        clientY: +clientY >> 0,
        button,
      });
      const record = kindRecord(this, mouseKind);
      if (record.state?.current) return;
      super.initUIEvent(type, bubbles, cancelable, view, detail);
      Object.assign(mouseOf(this), {
        screenX: data.screenX,
        screenY: data.screenY,
        clientX: data.clientX,
        clientY: data.clientY,
        button: data.button,
      });
      setRelatedTarget(this, relatedTarget);
      record.modifiers = updateModifiers(record.modifiers, { ctrlKey, altKey, shiftKey, metaKey });
    }
    override get [Symbol.toStringTag](): string {
      return "MouseEvent";
    }
  }

  type WheelEventInit = MouseEventInit & {
    deltaX?: number;
    deltaY?: number;
    deltaZ?: number;
    deltaMode?: number;
  };

  class WheelEvent extends MouseEvent {
    declare static readonly DOM_DELTA_PIXEL: 0;
    declare static readonly DOM_DELTA_LINE: 1;
    declare static readonly DOM_DELTA_PAGE: 2;
    declare readonly DOM_DELTA_PIXEL: 0;
    declare readonly DOM_DELTA_LINE: 1;
    declare readonly DOM_DELTA_PAGE: 2;

    static {
      Object.defineProperties(this, wheelModeDescriptors);
      Object.defineProperties(this.prototype, wheelModeDescriptors);
    }

    readonly #delta;
    constructor(type: string, init: (WheelEventInit | null) | undefined = undefined) {
      if (arguments.length < 1) throw new TypeError("An event type is required");
      super(type, init ?? undefined);
      this.#delta = {
        x: finiteNumber(init?.deltaX),
        y: finiteNumber(init?.deltaY),
        z: finiteNumber(init?.deltaZ),
        mode: Number(init?.deltaMode) >>> 0,
      };
    }
    get deltaX(): number {
      return this.#delta.x;
    }
    get deltaY(): number {
      return this.#delta.y;
    }
    get deltaZ(): number {
      return this.#delta.z;
    }
    get deltaMode(): number {
      return this.#delta.mode;
    }
    override get [Symbol.toStringTag](): string {
      return "WheelEvent";
    }
  }

  type TouchEventInit = UIEventInit &
    ModifierOptions & {
      touches?: Iterable<unknown>;
      targetTouches?: Iterable<unknown>;
      changedTouches?: Iterable<unknown>;
    };

  function copyTouches(value: Iterable<unknown> | undefined): unknown[] {
    if (value === undefined) return [];
    if (value === null || (typeof value !== "object" && typeof value !== "function"))
      throw new TypeError("Expected an iterable touch list");
    return [...value];
  }

  class TouchEvent extends UIEvent {
    readonly #touch;
    constructor(type: string, init: (TouchEventInit | null) | undefined = undefined) {
      if (arguments.length < 1) throw new TypeError("An event type is required");
      super(type, init ?? undefined);
      this.#touch = {
        changed: copyTouches(init?.changedTouches),
        target: copyTouches(init?.targetTouches),
        all: copyTouches(init?.touches),
        altKey: Boolean(init?.altKey),
        ctrlKey: Boolean(init?.ctrlKey),
        metaKey: Boolean(init?.metaKey),
        shiftKey: Boolean(init?.shiftKey),
      };
    }
    get touches(): unknown[] {
      return this.#touch.all;
    }
    get targetTouches(): unknown[] {
      return this.#touch.target;
    }
    get changedTouches(): unknown[] {
      return this.#touch.changed;
    }
    get altKey(): boolean {
      return this.#touch.altKey;
    }
    get ctrlKey(): boolean {
      return this.#touch.ctrlKey;
    }
    get metaKey(): boolean {
      return this.#touch.metaKey;
    }
    get shiftKey(): boolean {
      return this.#touch.shiftKey;
    }
    override get [Symbol.toStringTag](): string {
      return "TouchEvent";
    }
  }

  type PointerEventInit = MouseEventInit &
    Partial<
      Record<
        | "pointerId"
        | "width"
        | "height"
        | "pressure"
        | "tangentialPressure"
        | "tiltX"
        | "tiltY"
        | "twist"
        | "altitudeAngle"
        | "azimuthAngle"
        | "persistentDeviceId",
        number
      >
    > & {
      pointerType?: string;
      isPrimary?: boolean;
      coalescedEvents?: Iterable<PointerEvent>;
      predictedEvents?: Iterable<PointerEvent>;
    };

  function pointerData(init?: PointerEventInit): PointerData {
    return {
      pointerId: Number(init?.pointerId) | 0,
      width: finiteNumber(init?.width, 1),
      height: finiteNumber(init?.height, 1),
      pressure: finiteNumber(Math.fround(init?.pressure ?? 0)),
      tangentialPressure: finiteNumber(Math.fround(init?.tangentialPressure ?? 0)),
      tiltX: init?.tiltX === undefined ? undefined : Number(init.tiltX) | 0,
      tiltY: init?.tiltY === undefined ? undefined : Number(init.tiltY) | 0,
      twist: Number(init?.twist) | 0,
      altitudeAngle:
        init?.altitudeAngle === undefined ? undefined : finiteNumber(init.altitudeAngle),
      azimuthAngle: init?.azimuthAngle === undefined ? undefined : finiteNumber(init.azimuthAngle),
      pointerType: init?.pointerType === undefined ? "" : String(init.pointerType),
      isPrimary: Boolean(init?.isPrimary),
      persistentDeviceId: Number(init?.persistentDeviceId) | 0,
      coalescedEvents: Array.from(init?.coalescedEvents ?? []),
      predictedEvents: Array.from(init?.predictedEvents ?? []),
    };
  }

  class PointerEvent extends MouseEvent {
    constructor(type: string, init: PointerEventInit | undefined = undefined) {
      if (arguments.length < 1) throw new TypeError("An event type is required");
      super(type, init);
      const record = eventRecord(this);
      record.pointer = pointerData(init);
      record.kind = uiKind | mouseKind | pointerKind;
    }
    get pointerId() {
      return pointerOf(this).pointerId;
    }
    get width() {
      return pointerOf(this).width;
    }
    get height() {
      return pointerOf(this).height;
    }
    get pressure() {
      return pointerOf(this).pressure;
    }
    get tangentialPressure() {
      return pointerOf(this).tangentialPressure;
    }
    get tiltX() {
      return pointerOf(this).tiltX;
    }
    get tiltY() {
      return pointerOf(this).tiltY;
    }
    get twist() {
      return pointerOf(this).twist;
    }
    get altitudeAngle() {
      return pointerOf(this).altitudeAngle;
    }
    get azimuthAngle() {
      return pointerOf(this).azimuthAngle;
    }
    get pointerType() {
      return pointerOf(this).pointerType;
    }
    get isPrimary() {
      return pointerOf(this).isPrimary;
    }
    get persistentDeviceId() {
      return pointerOf(this).persistentDeviceId;
    }
    getCoalescedEvents(): PointerEvent[] {
      return pointerOf(this).coalescedEvents.slice() as PointerEvent[];
    }
    getPredictedEvents(): PointerEvent[] {
      return pointerOf(this).predictedEvents.slice() as PointerEvent[];
    }
    override get [Symbol.toStringTag](): string {
      return "PointerEvent";
    }
  }

  type KeyboardEventInit = UIEventInit &
    ModifierOptions & {
      key?: string;
      code?: string;
      location?: number;
      repeat?: boolean;
      isComposing?: boolean;
      charCode?: number;
      keyCode?: number;
    };

  class KeyboardEvent extends UIEvent {
    readonly #keyboard: Required<
      Pick<
        KeyboardEventInit,
        "key" | "code" | "location" | "repeat" | "isComposing" | "charCode" | "keyCode"
      >
    >;
    #modifiers: Set<string> | undefined;
    declare static readonly DOM_KEY_LOCATION_STANDARD: 0;
    declare static readonly DOM_KEY_LOCATION_LEFT: 1;
    declare static readonly DOM_KEY_LOCATION_RIGHT: 2;
    declare static readonly DOM_KEY_LOCATION_NUMPAD: 3;
    declare readonly DOM_KEY_LOCATION_STANDARD: 0;
    declare readonly DOM_KEY_LOCATION_LEFT: 1;
    declare readonly DOM_KEY_LOCATION_RIGHT: 2;
    declare readonly DOM_KEY_LOCATION_NUMPAD: 3;

    static {
      Object.defineProperties(this, keyLocationDescriptors);
      Object.defineProperties(this.prototype, keyLocationDescriptors);
    }
    constructor(type: string, init: KeyboardEventInit | undefined = undefined) {
      if (arguments.length < 1) throw new TypeError("An event type is required");
      super(type, init);
      this.#keyboard = {
        key: init?.key === undefined ? "" : String(init.key),
        code: init?.code === undefined ? "" : String(init.code),
        location: Number(init?.location) >>> 0,
        repeat: Boolean(init?.repeat),
        isComposing: Boolean(init?.isComposing),
        charCode: Number(init?.charCode) >>> 0,
        keyCode: Number(init?.keyCode) >>> 0,
      };
      this.#modifiers = modifierState(init);
    }
    get key() {
      return this.#keyboard.key;
    }
    get code() {
      return this.#keyboard.code;
    }
    get location() {
      return this.#keyboard.location;
    }
    get repeat() {
      return this.#keyboard.repeat;
    }
    get isComposing() {
      return this.#keyboard.isComposing;
    }
    get charCode() {
      return this.#keyboard.charCode;
    }
    get keyCode() {
      return this.#keyboard.keyCode;
    }
    get ctrlKey(): boolean {
      return this.#modifiers?.has("Control") ?? false;
    }
    get shiftKey(): boolean {
      return this.#modifiers?.has("Shift") ?? false;
    }
    get altKey(): boolean {
      return this.#modifiers?.has("Alt") ?? false;
    }
    get metaKey(): boolean {
      return this.#modifiers?.has("Meta") ?? false;
    }
    getModifierState(key: string): boolean {
      if (arguments.length < 1) throw new TypeError("A modifier key is required");
      const name = String(key);
      return this.#modifiers?.has(name) ?? false;
    }
    initKeyboardEvent(
      type: string,
      bubbles = false,
      cancelable = false,
      view: object | null = null,
      key = "",
      location = 0,
      ctrlKey = false,
      altKey = false,
      shiftKey = false,
      metaKey = false,
    ): void {
      if (arguments.length < 1) throw new TypeError("An event type is required");
      if (EventSlot.read(this)?.state?.current) return;
      super.initUIEvent(type, bubbles, cancelable, view, 0);
      this.#keyboard.key = String(key);
      this.#keyboard.location = Number(location) >>> 0;
      this.#modifiers = updateModifiers(this.#modifiers, { ctrlKey, altKey, shiftKey, metaKey });
    }
    override get [Symbol.toStringTag](): string {
      return "KeyboardEvent";
    }
  }

  type MessageEventInit = EventInit & {
    data?: unknown;
    origin?: string;
    lastEventId?: string;
    source?: object | null;
    ports?: Iterable<object>;
  };

  function messageData(init?: MessageEventInit, preserveUndefined = false) {
    return {
      data: preserveUndefined ? init?.data : (init?.data ?? null),
      origin: init?.origin === undefined ? "" : String(init.origin).toWellFormed(),
      lastEventId: init?.lastEventId === undefined ? "" : String(init.lastEventId),
      source: init?.source ?? null,
      ports: Object.freeze(init?.ports === undefined ? [] : Array.from(init.ports)),
    };
  }

  const postedMessage = Symbol();
  class MessageEvent extends Event {
    #message: ReturnType<typeof messageData>;
    constructor(type: string, init: MessageEventInit | undefined = undefined, key?: symbol) {
      if (arguments.length < 1) throw new TypeError("An event type is required");
      super(type, init);
      this.#message = messageData(init, key === postedMessage);
    }
    get data() {
      return this.#message.data;
    }
    get origin() {
      return this.#message.origin;
    }
    get lastEventId() {
      return this.#message.lastEventId;
    }
    get source() {
      return this.#message.source;
    }
    get ports() {
      return this.#message.ports;
    }
    initMessageEvent(
      type: string,
      bubbles = false,
      cancelable = false,
      data: unknown = null,
      origin = "",
      lastEventId = "",
      source: object | null = null,
      ports: Iterable<object> = [],
    ): void {
      if (arguments.length < 1) throw new TypeError("An event type is required");
      if (EventSlot.read(this)?.state?.current) return;
      const next = messageData({ data, origin, lastEventId, source, ports });
      super.initEvent(type, bubbles, cancelable);
      this.#message = next;
    }
    override get [Symbol.toStringTag](): string {
      return "MessageEvent";
    }
  }

  class InputEvent extends UIEvent {
    readonly #data: string | null;
    readonly #inputType: string;
    readonly #isComposing: boolean;
    constructor(
      type: string,
      init:
        | (UIEventInit & { data?: string | null; inputType?: string; isComposing?: boolean })
        | undefined = undefined,
    ) {
      if (arguments.length < 1) throw new TypeError("An event type is required");
      super(`${type}`, init);
      const data = init?.data;
      this.#data = data == null ? null : `${data}`;
      const inputType = init?.inputType;
      this.#inputType = inputType === undefined ? "" : `${inputType}`;
      this.#isComposing = Boolean(init?.isComposing);
    }
    get data(): string | null {
      return this.#data;
    }
    get inputType(): string {
      return this.#inputType;
    }
    get isComposing(): boolean {
      return this.#isComposing;
    }
    override get [Symbol.toStringTag](): string {
      return "InputEvent";
    }
  }

  class CompositionEvent extends UIEvent {
    #data: string;
    constructor(type: string, init: (UIEventInit & { data?: string }) | undefined = undefined) {
      if (arguments.length < 1) throw new TypeError("An event type is required");
      super(type, init);
      this.#data = init?.data === undefined ? "" : String(init.data);
    }
    get data(): string {
      return this.#data;
    }
    initCompositionEvent(
      type: string,
      bubbles = false,
      cancelable = false,
      view: object | null = null,
      data = "",
    ): void {
      if (arguments.length < 1) throw new TypeError("An event type is required");
      if (EventSlot.read(this)?.state?.current) return;
      super.initUIEvent(type, bubbles, cancelable, view, 0);
      this.#data = String(data);
    }
    override get [Symbol.toStringTag](): string {
      return "CompositionEvent";
    }
  }

  function invoke(
    target: object,
    event: Event,
    type: string,
    state: DispatchState,
    capture: boolean,
    inShadow: boolean,
  ): void {
    const phases = listeners.get(target)?.get(type);
    const list = capture ? phases?.capture : phases?.bubble;
    if (!list || !hasEntries(list)) return;
    list.holds++;
    try {
      deliver(list, target, event, state, inShadow);
    } finally {
      releaseList(list);
    }
  }

  function deliver(
    list: ListenerList,
    target: object,
    event: Event,
    state: DispatchState,
    inShadow: boolean,
  ): void {
    const snapshot = list.entries;
    list.shared = true;
    const context = inShadow ? undefined : eventContexts.get(target);
    for (const entry of snapshot) {
      if (state.immediate) break;
      if (entry.removed) continue;
      if (entry.signal && signalAborted(entry.signal)) {
        removeEntry(list, entry);
        continue;
      }
      if (entry.once) removeEntry(list, entry);
      state.passive = entry.passive;
      const previous = context?.current;
      if (context) context.current = event;
      try {
        if (typeof entry.listener === "function") Reflect.apply(entry.listener, target, [event]);
        else {
          const method: unknown = Reflect.get(entry.listener, "handleEvent");
          if (typeof method !== "function")
            throw typeError("EventListener.handleEvent is not callable");
          Reflect.apply(method, entry.listener, [event]);
        }
      } catch (cause) {
        if (entry.reportError) reportCallbackException(entry.listener, cause, entry.reportError);
        else
          queueMicrotask(() => {
            throw cause;
          });
      } finally {
        if (context) context.current = previous;
        state.passive = false;
      }
    }
  }

  function hasPathListeners(path: readonly object[], type: string): boolean {
    if (!typeListenerCounts.get(type)) return false;
    for (const node of path) {
      const phases = listeners.get(node)?.get(type);
      if (hasEntries(phases?.capture) || hasEntries(phases?.bubble)) return true;
    }
    return false;
  }

  class EventTarget {
    addEventListener(type: string, listener: Listener | null, options?: Options): void {
      if (this === undefined || this === null) {
        const target = defaultTarget?.();
        if (!target) throw new TypeError("Expected an EventTarget");
        return Reflect.apply(EventTarget.prototype.addEventListener, target, arguments);
      }
      const settings = listenerOptions(options);
      const capture = Boolean(settings ? settings.capture : options);
      const once = Boolean(settings?.once);
      const passive = settings?.passive;
      const signal = settings?.signal;
      if (signal !== undefined && signalAborted(signal)) return;
      if (!listener) return;
      bindEventContext(this);
      let byType = listeners.get(this);
      if (!byType) {
        // An author's Proxy of a target is no target; some nodes are Proxies of the engine's own.
        if (types.isProxy(this) && !isNode?.(this)) throw typeError("Expected an EventTarget");
        listeners.set(this, (byType = new Map()));
      }
      let phases = byType.get(type);
      if (!phases) byType.set(type, (phases = {}));
      const phase = capture ? "capture" : "bubble";
      const list = (phases[phase] ??= { entries: [], shared: false, holds: 0, removed: 0 });
      for (const entry of list.entries) {
        if (entry.listener !== listener || entry.removed) continue;
        if (!entry.signal || !signalAborted(entry.signal)) return;
        removeEntry(list, entry);
        break;
      }
      const entry: Entry = {
        type,
        listener,
        once,
        passive:
          passive === undefined
            ? (type === "touchstart" ||
                type === "touchmove" ||
                type === "wheel" ||
                type === "mousewheel") &&
              isDefaultPassiveTarget?.(this) === true
            : Boolean(passive),
        signal,
        removed: false,
        reportError,
      };
      const retained = type === "change" ? retainedTargets.get(this) : undefined;
      if (retained) {
        retained.set(entry, this);
        entry.retainedBy = retained;
      }
      if (signal) watchAbort(signal, list, entry);
      writableEntries(list).push(entry);
      typeListenerCounts.set(type, (typeListenerCounts.get(type) ?? 0) + 1);
    }

    removeEventListener(type: string, listener: Listener | null, options?: Options): void {
      if (this === undefined || this === null) {
        const target = defaultTarget?.();
        if (!target) throw new TypeError("Expected an EventTarget");
        return Reflect.apply(EventTarget.prototype.removeEventListener, target, arguments);
      }
      const settings = listenerOptions(options);
      const capture = Boolean(settings ? settings.capture : options);
      const phases = listeners.get(this)?.get(type);
      const list = capture ? phases?.capture : phases?.bubble;
      if (!list) return;
      const entry = list.entries.find((entry) => entry.listener === listener && !entry.removed);
      if (entry) removeEntry(list, entry);
    }

    dispatchEvent(event: Event): boolean {
      if (this === undefined || this === null) {
        const target = defaultTarget?.();
        if (!target) throw new TypeError("Expected an EventTarget");
        return Reflect.apply(EventTarget.prototype.dispatchEvent, target, arguments);
      }
      const record = eventRecord(event);
      if (record.uninitialized)
        throw new Exception("Event is not initialized", "InvalidStateError");
      const previousState = record.state;
      if (previousState?.current)
        throw new Exception("Event is already being dispatched", "InvalidStateError");
      const trust = record.trust;
      if (trust === false) record.trust = true;
      else if (trust === true) record.trust = undefined;
      const legacyTarget = trust === false ? legacyTargets.get(event) : undefined;
      if (legacyTarget) legacyTargets.delete(event);
      const target = legacyTarget ?? this;
      const related = record.related;
      // A related target outside every shadow tree retargets to itself against any node.
      const shadowRelated = related && hasShadowParents && shadowRootFor(related) !== undefined;
      const initialRelated = related && (shadowRelated ? retarget(related, this) : related);
      if (initialRelated === this && related !== this) {
        if (previousState) previousState.stopped = previousState.immediate = false;
        else record.stoppedEarly = false;
        return !eventCanceled(event);
      }
      const adjustedRelated = initialRelated ? [initialRelated] : undefined;
      const path: object[] = [this];
      let targets: object[] | undefined;
      let hasClosedRoot = false;
      let hasShadowPath = false;
      let adjustedTarget = target;
      let clearTarget = false;
      let originalRoot: object | undefined;
      let current: object = this;
      // initEvent is ignored while dispatching, so the type cannot change below.
      const type = record.type;
      const isLoad = type === "load";
      // With no listener of this type anywhere, no shadow boundary and no click activation, the
      // path is read by nothing: propagation is skipped below and the target needs no adjustment.
      const isUnobserved = pathUnobserved(record, type);
      // Snapshot the path before any listener can change the tree.
      for (; !isUnobserved;) {
        const slot = assignedSlot?.(current);
        const direct = slot ?? parent.get(current);
        if (direct) {
          // A Document has no event parent for load, including synthetic dispatch.
          if (isLoad && isWindow?.(direct)) break;
          current = direct;
        } else {
          const boundary = shadowParents.get(current);
          if (!boundary) break;
          hasShadowPath = true;
          hasClosedRoot ||= boundary.closed;
          originalRoot ??= shadowRootFor(this);
          if (!record.composed && current === originalRoot) {
            clearTarget = true;
            break;
          }
          if (shadowRootFor(adjustedTarget) === current) {
            if (related && retarget(related, boundary.host) === boundary.host) {
              clearTarget = true;
              break;
            }
            targets ??= Array<object>(path.length).fill(target);
            adjustedTarget = boundary.host;
          }
          current = boundary.host;
        }
        path.push(current);
        targets?.push(adjustedTarget);
        if (related) adjustedRelated?.push(shadowRelated ? retarget(related, current) : related);
      }
      const lastRelated = adjustedRelated?.at(-1);
      if (shadowRelated && lastRelated && shadowRootFor(lastRelated)) clearTarget = true;
      const shadowItems = hasShadowPath
        ? path.map((item) => shadowRootFor(item) !== undefined)
        : undefined;
      const closedMembership = hasClosedRoot
        ? new Map(path.map((item) => [item, closedRootsFor(item)]))
        : undefined;
      const state: DispatchState = {
        target,
        current: null,
        path,
        closedMembership,
        relatedTarget: undefined,
        phase: 0,
        stopped: previousState?.stopped ?? record.stoppedEarly,
        immediate: false,
        passive: false,
      };
      record.stoppedEarly = false;
      record.state = state;
      const finishActivation =
        type === "click" && record.mouse ? activation?.(path, event as MouseEvent) : undefined;
      // With no listener on the path after pre-activation, no author code can run before the
      // dispatch completes: propagation would only rewrite state that is reset below, so it is
      // skipped by starting stopped (the flag is cleared below). Related targets keep the full
      // walk because their final value comes from it.
      if (!related && !hasPathListeners(path, type)) state.stopped = true;
      for (let index = path.length - 1; index > 0 && !state.stopped; index--) {
        const ancestor = path[index];
        if (!ancestor) continue;
        state.target = targets?.[index] ?? target;
        if (adjustedRelated) state.relatedTarget = adjustedRelated[index] ?? null;
        state.phase = state.target === ancestor ? 2 : 1;
        state.current = ancestor;
        invoke(ancestor, event, type, state, true, shadowItems?.[index] ?? false);
      }
      if (!state.stopped) {
        state.target = target;
        if (initialRelated) state.relatedTarget = initialRelated;
        state.phase = 2;
        state.current = this;
        invoke(this, event, type, state, true, shadowItems?.[0] ?? false);
        if (!state.stopped) invoke(this, event, type, state, false, shadowItems?.[0] ?? false);
      }
      if (record.bubbles || targets) {
        for (let index = 1; index < path.length && !state.stopped; index++) {
          const ancestor = path[index];
          if (!ancestor) continue;
          state.target = targets?.[index] ?? target;
          const atTarget = state.target === ancestor;
          if (!atTarget && !record.bubbles) continue;
          if (adjustedRelated) state.relatedTarget = adjustedRelated[index] ?? null;
          state.phase = atTarget ? 2 : 3;
          state.current = ancestor;
          invoke(ancestor, event, type, state, false, shadowItems?.[index] ?? false);
        }
      }
      state.target = clearTarget ? null : adjustedTarget;
      if (related) {
        const finalRelated = clearTarget ? null : (state.relatedTarget ?? null);
        setRelatedTarget(event, finalRelated);
        state.relatedTarget = finalRelated;
      }
      state.current = null;
      state.phase = 0;
      state.path = emptyPath;
      state.closedMembership = undefined;
      state.stopped = state.immediate = false;
      finishActivation?.(eventCanceled(event));
      return !eventCanceled(event);
    }
  }
  const targetDispatch = EventTarget.prototype.dispatchEvent;

  for (const name of ["addEventListener", "removeEventListener", "dispatchEvent"]) {
    Object.defineProperty(EventTarget.prototype, name, { enumerable: true });
  }

  function createAbortInterfaces(scheduleTimeout: (callback: () => void, delay: number) => number) {
    const nativeAdd = NativeSignal.prototype.addEventListener;
    const nativeRemove = NativeSignal.prototype.removeEventListener;
    const nativeDispatch = NativeSignal.prototype.dispatchEvent;
    const retainedSignals = new WeakSet<AbortSignal>();
    const keepSignalAlive = () => {};
    const defaultReason = () => new Exception("This operation was aborted", "AbortError");

    // Native composite signals retain active subscriptions through Node’s listener hooks.
    function updateSignalRetention(signal: AbortSignal): void {
      if (!retainedSignals.has(signal) || signal.aborted) return;
      const phases = listeners.get(signal)?.get("abort");
      if (hasEntries(phases?.capture) || hasEntries(phases?.bubble))
        Reflect.apply(nativeAdd, signal, ["abort", keepSignalAlive, { once: true }]);
      else Reflect.apply(nativeRemove, signal, ["abort", keepSignalAlive]);
    }

    type AbortHandler = (event: globalThis.Event) => unknown;
    const abortHandlers = new WeakMap<
      AbortSignal,
      { handler: AbortHandler; listener: (event: Event) => void }
    >();

    class AbortSignal extends NativeSignal {
      static override abort(reason?: unknown): AbortSignal {
        return wrapSignal(NativeSignal.abort(reason === undefined ? defaultReason() : reason));
      }
      static override timeout(milliseconds: number): AbortSignal {
        const delay = Math.trunc(+milliseconds);
        if (!Number.isFinite(delay) || delay < 0 || delay >= 2 ** 64)
          throw new TypeError("Timeout must be an unsigned long long");
        const controller = new AbortController();
        const signal = controller.signal;
        scheduleTimeout(
          () => controller.abort(new Exception("The operation timed out.", "TimeoutError")),
          delay,
        );
        return signal;
      }
      static override any(signals: globalThis.AbortSignal[]): AbortSignal {
        const signal = wrapSignal(NativeSignal.any(signals));
        retainedSignals.add(signal);
        return signal;
      }
      override addEventListener(
        type: string,
        listener: Listener | Parameters<typeof nativeAdd>[1] | null,
        options?: Options,
      ): void {
        // Node supplies symbol-keyed options for its internal abort subscriptions.
        if (
          options &&
          typeof options === "object" &&
          Object.getOwnPropertySymbols(options).length
        ) {
          Reflect.apply(nativeAdd, this, [type, listener, options]);
          return;
        }
        Reflect.apply(EventTarget.prototype.addEventListener, this, [type, listener, options]);
        if (type === "abort") updateSignalRetention(this);
      }
      override removeEventListener(
        type: string,
        listener: Listener | Parameters<typeof nativeAdd>[1] | null,
        options?: Options,
      ): void {
        Reflect.apply(nativeRemove, this, [type, listener, options]);
        Reflect.apply(EventTarget.prototype.removeEventListener, this, [type, listener, options]);
        if (type === "abort") updateSignalRetention(this);
      }
      override dispatchEvent(event: Event | globalThis.Event): boolean {
        if (event instanceof NativeEvent && event.type === "abort" && event.isTrusted) {
          runAbortSteps(this);
          const result = Reflect.apply(nativeDispatch, this, [event]);
          const abort = new Event("abort");
          eventRecord(abort).trust = false;
          Reflect.apply(EventTarget.prototype.dispatchEvent, this, [abort]);
          return result;
        }
        const result = Reflect.apply(EventTarget.prototype.dispatchEvent, this, [event]);
        if (event.type === "abort") updateSignalRetention(this);
        return result;
      }
      override get onabort(): AbortHandler | null {
        return abortHandlers.get(this)?.handler ?? null;
      }
      override set onabort(value: AbortHandler | null) {
        const existing = abortHandlers.get(this);
        if (typeof value !== "function") {
          if (existing) this.removeEventListener("abort", existing.listener);
          abortHandlers.delete(this);
        } else if (existing) {
          existing.handler = value;
        } else {
          const slot = {
            handler: value,
            listener: (event: Event) => {
              const handler = slot.handler;
              Reflect.apply(handler, this, [event]);
            },
          };
          abortHandlers.set(this, slot);
          this.addEventListener("abort", slot.listener);
        }
      }
    }

    function wrapSignal(signal: globalThis.AbortSignal): AbortSignal {
      if (Object.getPrototypeOf(signal) !== AbortSignal.prototype)
        Object.setPrototypeOf(signal, AbortSignal.prototype);
      return signal as AbortSignal;
    }

    class AbortController extends NativeController {
      override get signal(): AbortSignal {
        return wrapSignal(super.signal);
      }
      override abort(reason?: unknown): void {
        super.abort(reason === undefined ? defaultReason() : reason);
      }
    }

    // Bundling deconflicts these names against the native constructors above.
    Object.defineProperty(AbortSignal, "name", { value: "AbortSignal", configurable: true });
    Object.defineProperty(AbortController, "name", {
      value: "AbortController",
      configurable: true,
    });
    for (const name of ["abort", "timeout", "any"]) {
      Object.defineProperty(AbortSignal, name, { enumerable: true });
    }
    eventContexts.set(AbortSignal.prototype, eventContext);
    steppedSignalPrototypes.add(AbortSignal.prototype);
    return { AbortController, AbortSignal };
  }

  eventContexts.set(EventTarget.prototype, eventContext);

  return {
    Event,
    BeforeUnloadEvent,
    CloseEvent,
    TransitionEvent,
    PageTransitionEvent,
    BlobEvent,
    PromiseRejectionEvent,
    DeviceMotionEvent,
    DeviceMotionEventAcceleration,
    DeviceMotionEventRotationRate,
    DeviceOrientationEvent,
    createBeforeUnloadEvent(): BeforeUnloadEvent {
      return new BeforeUnloadEvent(eventConstructionKey, "");
    },
    CustomEvent,
    UIEvent,
    FocusEvent,
    MouseEvent,
    WheelEvent,
    TouchEvent,
    PointerEvent,
    KeyboardEvent,
    MessageEvent,
    createPostedMessage(data: unknown): MessageEvent {
      const event = new MessageEvent("message", { data }, postedMessage);
      eventRecord(event).trust = false;
      return event;
    },
    CompositionEvent,
    InputEvent,
    EventTarget,
    createAbortInterfaces,
    currentEvent: () => eventContext.current as Event | undefined,
    parent,
    relatedTargetOf: (event: Event) => relatedTargetOf(eventRecord(event)),
    /** The event's shared state record; throws a TypeError for anything that is not an event. */
    record: eventRecord,
    /**
     * Whether a listener of `type` exists on any target. Without one, an event built and
     * dispatched only by internal activation reaches no script and need not be built at all.
     */
    typeObserved(type: string): boolean {
      return Boolean(typeListenerCounts.get(type));
    },
    /** Whether dispatching `event` as `type` now would read no event path, so none needs binding. */
    pathUnobserved(event: object, type: string): boolean {
      const record = EventSlot.read(event);
      return record !== undefined && pathUnobserved(record, type);
    },
    linkShadow(root: EventTarget, host: EventTarget, closed: boolean): void {
      shadowParents.set(root, { host, closed });
      hasShadowParents = true;
    },
    /** Dispatches an engine event on a target that is no node, whatever a page did to the public method. */
    fire(target: object, event: Event): boolean {
      return Reflect.apply(targetDispatch, target, [event]);
    },
    trusted<T extends Event>(event: T, legacyTarget?: object): T {
      eventRecord(event).trust = false;
      if (legacyTarget) legacyTargets.set(event, legacyTarget);
      return event;
    },
    legacy<T extends Event>(event: T): T {
      eventRecord(event).uninitialized = true;
      return event;
    },
    hasListeners(target: EventTarget): boolean {
      const byType = listeners.get(target);
      if (!byType) return false;
      for (const { capture, bubble } of byType.values()) {
        if (hasEntries(capture) || hasEntries(bubble)) return true;
      }
      return false;
    },
    /** Keeps `target` in `active` while it has `change` listeners; the caller owns the map. */
    retainWhileListening(target: EventTarget, active: Map<object, object>): void {
      retainedTargets.set(target, active);
    },
    clear(target: EventTarget): void {
      const byType = listeners.get(target);
      if (!byType) return;
      listeners.delete(target);
      for (const { capture, bubble } of byType.values()) {
        for (const list of [capture, bubble]) {
          if (!list) continue;
          list.holds++;
          for (const entry of list.entries) removeEntry(list, entry);
          releaseList(list);
        }
      }
    },
  };
}
