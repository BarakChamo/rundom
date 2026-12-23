// Owns same-document history entries and URL rewrite rules.
type HistoryContext = {
  readURL: () => URL;
  readBaseURL: () => string;
  parseURL: (value: string, base: string) => URL | null;
  activate: (url: URL) => void;
  dispatchTraversal: (state: unknown, previous: URL, next: URL) => void;
  isClosed: () => boolean;
  reload: () => void;
  Exception: typeof DOMException;
  queueTraversal: (callback: () => void) => void;
};

function canRewrite(current: URL, next: URL): boolean {
  if (
    current.protocol !== next.protocol ||
    current.username !== next.username ||
    current.password !== next.password ||
    current.host !== next.host
  )
    return false;
  if (current.protocol === "http:" || current.protocol === "https:") return true;
  return current.pathname === next.pathname && current.search === next.search;
}

type HistoryOperations = {
  length: () => number;
  state: () => unknown;
  update: (state: unknown, target: string | null | undefined, replace: boolean) => void;
  go: (delta: number) => void;
};
/** Shared by every Window, so one History interface's methods work on another's object. */
const histories = new WeakMap<object, HistoryOperations>();

function operationsOf(history: object): HistoryOperations {
  const operations = histories.get(history);
  if (!operations) throw new TypeError("Expected a History");
  return operations;
}

/** Creates the History interface and the entry list for one Window. */
export function createHistory(context: HistoryContext) {
  type Entry = { url: URL; state: unknown };
  const entries: Entry[] = [{ url: context.readURL(), state: null }];
  let index = 0;
  let traversalGeneration = 0;
  const token = Symbol();

  function assertActive(): void {
    if (context.isClosed())
      throw new context.Exception(
        "History belongs to a document that is not fully active",
        "SecurityError",
      );
  }

  function update(state: unknown, target: string | null | undefined, replace: boolean): void {
    assertActive();
    const active = context.readURL();
    const value = target == null ? "" : String(target);
    const base = value === "" ? active.href : context.readBaseURL();
    const method = replace ? "replaceState" : "pushState";
    const next = value === "" ? active : context.parseURL(value, base);
    if (!next)
      throw new context.Exception(
        `Could not parse url argument "${value}" to ${method}() against base URL "${base}".`,
        "SecurityError",
      );
    if (!canRewrite(active, next))
      throw new context.Exception(
        `${method}() cannot update history to the URL ${next.href}.`,
        "SecurityError",
      );

    const entry = { url: next, state };
    if (replace) entries[index] = entry;
    else {
      traversalGeneration++;
      entries.splice(index + 1, entries.length, entry);
      index++;
    }
    context.activate(next);
  }

  function go(delta: number): void {
    assertActive();
    if (delta === 0) {
      context.reload();
      return;
    }
    const generation = traversalGeneration;
    context.queueTraversal(() => {
      if (generation !== traversalGeneration) return;
      const target = index + delta;
      const entry = entries[target];
      if (!entry) return;
      const previous = context.readURL();
      index = target;
      context.activate(entry.url);
      context.dispatchTraversal(entry.state, previous, entry.url);
    });
  }

  class History {
    constructor(key: symbol) {
      if (key !== token) throw new TypeError("Illegal constructor");
    }
    get length(): number {
      return operationsOf(this).length();
    }
    get state(): unknown {
      return operationsOf(this).state();
    }
    pushState(state: unknown, title: string, target?: string | null): void {
      if (arguments.length < 2) throw new TypeError("pushState requires two arguments");
      String(title);
      operationsOf(this).update(state, target, false);
    }
    replaceState(state: unknown, title: string, target?: string | null): void {
      if (arguments.length < 2) throw new TypeError("replaceState requires two arguments");
      String(title);
      operationsOf(this).update(state, target, true);
    }
    go(delta = 0): void {
      operationsOf(this).go(Number(delta) | 0);
    }
    back(): void {
      operationsOf(this).go(-1);
    }
    forward(): void {
      operationsOf(this).go(1);
    }
  }

  const history = new History(token);
  histories.set(history, {
    length() {
      assertActive();
      return entries.length;
    },
    state() {
      assertActive();
      return entries[index]?.state;
    },
    update,
    go,
  });

  return {
    History,
    history,
    cancelTraversal(): void {
      traversalGeneration++;
    },
    reconfigure(url: URL): void {
      const entry = entries[index];
      if (entry) entry.url = url;
    },
  };
}
