// Maps flow-relative longhands to physical ones as jsdom 31.0.1 does, so either side of a pair takes the later declaration.

// lib/jsdom/living/css/properties/logical.js of jsdom 31.0.1, copied as data so the cascade does not
// load jsdom: each group lists its flow-relative longhands, then its physical ones.
// test/css-logical.test.ts fails on drift.
const groups: Record<string, readonly [string, string]> = {
  "background-position": [
    "background-position-inline background-position-block",
    "background-position-x background-position-y",
  ],
  "background-repeat": [
    "background-repeat-inline background-repeat-block",
    "background-repeat-x background-repeat-y",
  ],
  "border-clip": [
    "border-block-end-clip border-block-start-clip border-inline-end-clip border-inline-start-clip",
    "border-bottom-clip border-left-clip border-right-clip border-top-clip",
  ],
  "border-color": [
    "border-block-end-color border-block-start-color border-inline-end-color border-inline-start-color",
    "border-bottom-color border-left-color border-right-color border-top-color",
  ],
  "border-radius": [
    "border-end-end-radius border-end-start-radius border-start-end-radius border-start-start-radius",
    "border-bottom-left-radius border-bottom-right-radius border-top-left-radius border-top-right-radius",
  ],
  "border-style": [
    "border-block-end-style border-block-start-style border-inline-end-style border-inline-start-style",
    "border-bottom-style border-left-style border-right-style border-top-style",
  ],
  "border-width": [
    "border-block-end-width border-block-start-width border-inline-end-width border-inline-start-width",
    "border-bottom-width border-left-width border-right-width border-top-width",
  ],
  "contain-intrinsic-size": [
    "contain-intrinsic-block-size contain-intrinsic-inline-size",
    "contain-intrinsic-height contain-intrinsic-width",
  ],
  "corner-shape": [
    "corner-end-end-shape corner-end-start-shape corner-start-end-shape corner-start-start-shape",
    "corner-bottom-left-shape corner-bottom-right-shape corner-top-left-shape corner-top-right-shape",
  ],
  inset: [
    "inset-block-end inset-block-start inset-inline-end inset-inline-start",
    "bottom left right top",
  ],
  margin: [
    "margin-block-end margin-block-start margin-inline-end margin-inline-start",
    "margin-bottom margin-left margin-right margin-top",
  ],
  "max-size": ["max-block-size max-inline-size", "max-height max-width"],
  "min-size": ["min-block-size min-inline-size", "min-height min-width"],
  overflow: ["overflow-block overflow-inline", "overflow-x overflow-y"],
  "overflow-clip-margin": [
    "overflow-clip-margin-block-end overflow-clip-margin-block-start overflow-clip-margin-inline-end overflow-clip-margin-inline-start",
    "overflow-clip-margin-bottom overflow-clip-margin-left overflow-clip-margin-right overflow-clip-margin-top",
  ],
  "overscroll-behavior": [
    "overscroll-behavior-block overscroll-behavior-inline",
    "overscroll-behavior-x overscroll-behavior-y",
  ],
  padding: [
    "padding-block-end padding-block-start padding-inline-end padding-inline-start",
    "padding-bottom padding-left padding-right padding-top",
  ],
  "scroll-margin": [
    "scroll-margin-block-end scroll-margin-block-start scroll-margin-inline-end scroll-margin-inline-start",
    "scroll-margin-bottom scroll-margin-left scroll-margin-right scroll-margin-top",
  ],
  "scroll-padding": [
    "scroll-padding-block-end scroll-padding-block-start scroll-padding-inline-end scroll-padding-inline-start",
    "scroll-padding-bottom scroll-padding-left scroll-padding-right scroll-padding-top",
  ],
  size: ["block-size inline-size", "height width"],
};

export const logicalGroups: ReadonlyMap<string, readonly [readonly string[], readonly string[]]> =
  new Map(
    Object.entries(groups).map(([name, [logical, physical]]) => [
      name,
      [logical.split(" "), physical.split(" ")] as const,
    ]),
  );

/** Every name of a group, mapped to the other side's names: the ones it can pair with in some writing mode. */
export const logicalCounterparts: ReadonlyMap<string, readonly string[]> = new Map(
  [...logicalGroups.values()].flatMap(([logical, physical]) => [
    ...logical.map((name) => [name, physical] as const),
    ...physical.map((name) => [name, logical] as const),
  ]),
);

type FlowSides = {
  readonly blockStart: string;
  readonly blockEnd: string;
  readonly inlineStart: string;
  readonly inlineEnd: string;
};
const sides = (blockStart: string, blockEnd: string, inlineStart: string, inlineEnd: string) => ({
  blockStart,
  blockEnd,
  inlineStart,
  inlineEnd,
});
// lib/jsdom/living/css/utils/writing-mode.js: [ltr, rtl] per writing mode.
const horizontalLTR = sides("top", "bottom", "left", "right");
const verticalLRLTR = sides("left", "right", "top", "bottom");
const verticalLRRTL = sides("left", "right", "bottom", "top");
const horizontal = [horizontalLTR, sides("top", "bottom", "right", "left")] as const;
const verticalRL = [
  sides("right", "left", "top", "bottom"),
  sides("right", "left", "bottom", "top"),
] as const;
const flowSides = new Map<string, readonly [FlowSides, FlowSides]>([
  ["horizontal-tb", horizontal],
  ["vertical-rl", verticalRL],
  ["vertical-lr", [verticalLRLTR, verticalLRRTL]],
  ["sideways-rl", verticalRL],
  ["sideways-lr", [verticalLRRTL, verticalLRLTR]],
]);

// lib/jsdom/living/css/utils/logical-properties.js physicalName.
function physicalName(property: string, flow: FlowSides): string {
  const horizontalFlow = flow.blockStart === "top";
  if (/-(?:start|end)-(?:start|end)-/.test(property))
    return property.replace(/-(start|end)-(start|end)-/, (_, block: string, inline: string) => {
      const blockSide = block === "start" ? flow.blockStart : flow.blockEnd;
      const inlineSide = inline === "start" ? flow.inlineStart : flow.inlineEnd;
      return horizontalFlow ? `-${blockSide}-${inlineSide}-` : `-${inlineSide}-${blockSide}-`;
    });
  if (/(?:block|inline)-(?:start|end)/.test(property))
    return property
      .replace(/(block|inline)-(start|end)/, (_, axis: string, edge: string) =>
        axis === "block"
          ? edge === "start"
            ? flow.blockStart
            : flow.blockEnd
          : edge === "start"
            ? flow.inlineStart
            : flow.inlineEnd,
      )
      .replace(/^inset-/, "");
  if (property.endsWith("-size"))
    return property.replace(/(block|inline)-size$/, (_, axis: string) =>
      (axis === "block") === horizontalFlow ? "height" : "width",
    );
  return property.replace(/(block|inline)$/, (_, axis: string) =>
    (axis === "block") === horizontalFlow ? "y" : "x",
  );
}

const pairs = new Map<FlowSides, ReadonlyMap<string, string>>();
/**
 * Each flow-relative longhand and the physical longhand it maps to for a computed writing mode and
 * used direction; an unknown writing mode maps as horizontal-tb.
 */
export function logicalPairs(writingMode: string, rtl: boolean): ReadonlyMap<string, string> {
  const flow = (flowSides.get(writingMode) ?? horizontal)[rtl ? 1 : 0];
  let known = pairs.get(flow);
  if (!known) {
    const map = new Map<string, string>();
    for (const [logical] of logicalGroups.values())
      for (const name of logical) map.set(name, physicalName(name, flow));
    pairs.set(flow, (known = map));
  }
  return known;
}
