// Transfers the private completed fragment tree without repeatedly shifting a large donor array.
import {
  Parser,
  html,
  parseFragment,
  type DefaultTreeAdapterTypes as Raw,
  type ParserOptions,
  type TreeAdapter,
} from "parse5";
import { scanFragment } from "./fast-fragment.js";

import { rawTreeAdapter as tree, withRawTreeAdapter } from "./raw-nodes.js";

// node:assert/strict loads seven built-in modules at start-up; an invariant only fails on a
// programmer error, so the module is loaded on that failure and throws the same AssertionError.
function invariant(value: unknown, message: string): asserts value {
  if (value) return;
  const assert: typeof import("node:assert/strict") =
    process.getBuiltinModule("node:assert/strict");
  assert(value, message);
}

// Project-owned adapters and the composed element callbacks they add to the default adapter.
const elementCallbacks = new WeakMap<
  TreeAdapter<Raw.DefaultTreeAdapterMap>,
  (node: Raw.Element) => void
>();
/** Adds a project-owned metadata callback without exposing private parser arrays to author code.
 * The callback must keep raw storage private and only read the element it is given, because the
 * one-pass scanner calls it after building the whole tree. Foreign/custom base adapters retain
 * their full protocol.
 */
export function createOwnedElementAdapter({
  adapter,
  onElement,
}: {
  adapter: TreeAdapter<Raw.DefaultTreeAdapterMap>;
  onElement: (node: Raw.Element) => void;
}): TreeAdapter<Raw.DefaultTreeAdapterMap> {
  const result: TreeAdapter<Raw.DefaultTreeAdapterMap> = {
    ...adapter,
    createElement(...args: Parameters<typeof tree.createElement>) {
      const node = adapter.createElement(...args);
      onElement(node);
      return node;
    },
  };
  const inner = elementCallbacks.get(adapter);
  if (inner)
    elementCallbacks.set(result, (node) => {
      inner(node);
      onElement(node);
    });
  else if (adapter === tree) elementCallbacks.set(result, onElement);
  return result;
}

function takeOwnedFragment(parser: Parser<Raw.DefaultTreeAdapterMap>): Raw.DocumentFragment {
  const root = tree.getFirstChild(parser.document);
  invariant(root && "childNodes" in root, "A completed fragment parser owns its synthetic root");
  const fragment = tree.createDocumentFragment();
  // No author-owned adapter or live DOM handle observes these private arrays.
  const children = root.childNodes;
  root.childNodes = [];
  fragment.childNodes = children;
  // Indexed iteration avoids an iterator result per child while this frame is unoptimized.
  for (let index = 0; index < children.length; index++) {
    const child = children[index];
    if (child) child.parentNode = fragment;
  }
  return fragment;
}

/** Parses inactive HTML with canonical raw storage; custom adapters retain parse5's complete protocol. */
export function parseOwnedHTMLFragment({
  context,
  markup,
  options,
}: {
  context: Raw.ParentNode;
  markup: string;
  options: ParserOptions<Raw.DefaultTreeAdapterMap>;
}): Raw.DocumentFragment {
  const adapter = options.treeAdapter ?? tree;
  const onElement = elementCallbacks.get(adapter);
  if (adapter !== tree && !onElement) return parseFragment(context, markup, options);
  if (!options.sourceCodeLocationInfo && !options.onParseError && tree.isElementNode(context)) {
    const fragment = scanFragment({ context, markup, onElement });
    if (fragment) return fragment;
  }
  const parser = Parser.getFragmentParser<Raw.DefaultTreeAdapterMap>(
    context,
    withRawTreeAdapter(options),
  );
  parser.tokenizer.write(markup, true);
  return takeOwnedFragment(parser);
}

type ReplacementEffects = {
  ids: Set<string> | undefined;
  hasDocumentNames: boolean;
  hasDetails: boolean;
  hasConnectionEffects: boolean;
  hasScripts: boolean;
};

const maximumReplacementIds = 128;
// Fragment contexts whose insertion mode foster-parents, drops or relocates character tokens.
const textMovingContexts = new Set([
  "html",
  "head",
  "colgroup",
  "frameset",
  "table",
  "tbody",
  "thead",
  "tfoot",
  "tr",
]);
// Tokenizer states that read `&` literally; `noscript` is absent because its state follows scripting.
const rawTextContexts = new Set([
  "style",
  "script",
  "xmp",
  "iframe",
  "noembed",
  "noframes",
  "plaintext",
]);

/** Parses ordinary replacement markup and records conservative effects before the tree is published. */
export function parseHTMLReplacement({
  context,
  markup,
  options,
}: Parameters<typeof parseOwnedHTMLFragment>[0]): {
  fragment: Raw.DocumentFragment;
  effects: ReplacementEffects;
} {
  const effects: ReplacementEffects = {
    ids: new Set(),
    hasDocumentNames: false,
    hasDetails: false,
    hasConnectionEffects: false,
    hasScripts: false,
  };
  const base = options.treeAdapter ?? tree;
  const isHTMLContext = tree.isElementNode(context) && context.namespaceURI === html.NS.HTML;
  // Markup the tokenizer emits unchanged (no tag, character reference, newline normalization or
  // NUL handling) becomes exactly one text node wherever the context's insertion mode inserts
  // characters as they come; the listed contexts move or drop text instead.
  if (
    (base === tree || elementCallbacks.has(base)) &&
    !options.sourceCodeLocationInfo &&
    tree.isElementNode(context) &&
    !(isHTMLContext && textMovingContexts.has(context.tagName)) &&
    !(isHTMLContext && rawTextContexts.has(context.tagName) ? /[<\r\0]/ : /[<&\r\0]/).test(markup)
  ) {
    const fragment = base.createDocumentFragment();
    if (markup) base.insertText(fragment, markup);
    return { fragment, effects };
  }
  function recordIds(attrs: Raw.Element["attrs"]): void {
    const ids = effects.ids;
    if (!ids) return;
    for (let index = 0; index < attrs.length; index++) {
      const attr = attrs[index];
      if (!attr || attr.name !== "id" || attr.namespace || !attr.value) continue;
      ids.add(attr.value);
      if (ids.size > maximumReplacementIds) {
        effects.ids = undefined;
        return;
      }
    }
  }
  const adapter = createOwnedElementAdapter({
    adapter: base,
    onElement(node) {
      recordIds(node.attrs);
      // Parsed or discarded elements may overstate the effects. The final tree
      // still decides membership and order when any corresponding effect is possible.
      switch (node.tagName) {
        case "iframe":
          effects.hasDocumentNames = true;
          effects.hasConnectionEffects = true;
          break;
        case "embed":
        case "form":
        case "img":
        case "object":
          effects.hasDocumentNames = true;
          break;
        case "details":
          effects.hasDetails = true;
          break;
        case "script":
          effects.hasScripts = true;
          break;
        case "frame":
        case "link":
        case "style":
        case "input":
          effects.hasConnectionEffects = true;
          break;
        default:
          if (node.tagName.endsWith(":script")) effects.hasScripts = true;
      }
    },
  });
  adapter.adoptAttributes = (recipient, attrs) => {
    base.adoptAttributes(recipient, attrs);
    recordIds(attrs);
  };
  const fragment = parseOwnedHTMLFragment({
    context,
    markup,
    options: { ...options, treeAdapter: adapter },
  });
  return { fragment, effects };
}
