// Preprocesses jsdom 31.0.1's default stylesheet into src/css-user-agent-rules.ts: compiled
// selectors with a candidate index, each rule's specified longhands for the cascade, and the
// computed values the no-author-stylesheet snapshot may use. Run `node scripts/generate-user-agent-rules.mjs`
// after a jsdom upgrade; test/css-user-agent-rules.test.ts fails while the checked-in table is stale.
import { createRequire } from "node:module";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const reference = "rundom-css-reference";
export const sheetPath = require.resolve(`${reference}/lib/jsdom/browser/default-stylesheet.css`);
const namespaceKeys = new Map([
  ["http://www.w3.org/1999/xhtml", "h"],
  ["http://www.w3.org/2000/svg", "s"],
]);
const specificityBase = 131_072;
const never = new Set(["visited", "active", "popover-open", "autofill", "modal"]);
const headings = ["h1", "h2", "h3", "h4", "h5", "h6"];

function fail(message) {
  throw new Error(`user-agent stylesheet: ${message}`);
}

/** Compiles one css-tree Selector; `nested` marks an :is()/:not() argument, whose subject ignores the default namespace. */
function compileSelector(node, namespaces, nested) {
  const compounds = [];
  let compound = {};
  let pseudoElement = "";
  const specificity = [0, 0, 0];
  let dynamic;
  const finish = () => {
    compounds.push(compound);
    compound = {};
  };
  for (const part of node.children.toArray()) {
    if (part.type === "Combinator") {
      if (part.name !== " " && part.name !== ">") fail(`combinator ${part.name}`);
      finish();
      compound.combinator = part.name;
    } else if (part.type === "TypeSelector") {
      const [prefix, name] = part.name.includes("|")
        ? part.name.split("|")
        : [undefined, part.name];
      compound.type = true;
      if (prefix !== "*") compound.namespace = namespaceKeys.get(namespaces.get(prefix ?? ""));
      if (prefix !== "*" && !compound.namespace) fail(`namespace ${prefix}`);
      if (name !== "*") {
        // Only HTML type selectors match case-insensitively.
        compound.name =
          compound.namespace === "h" || prefix === undefined ? name.toLowerCase() : name;
        specificity[2]++;
      }
    } else if (part.type === "AttributeSelector") {
      const [prefix, name] = part.name.name.includes("|")
        ? part.name.name.split("|")
        : [undefined, part.name.name];
      const value = part.value ? (part.value.value ?? part.value.name) : "";
      if (part.matcher && part.matcher !== "=" && part.matcher !== "^=") fail(part.matcher);
      (compound.attributes ??= []).push([
        name,
        prefix === undefined ? null : (namespaces.get(prefix) ?? fail(`prefix ${prefix}`)),
        part.matcher ?? "",
        part.flags === "i" ? value.toLowerCase() : value,
        part.flags === "i",
      ]);
      specificity[1]++;
    } else if (part.type === "PseudoClassSelector") {
      const name = part.name.toLowerCase();
      const argument = part.children?.first;
      let pseudo;
      if (name === "is" || name === "not" || name === "where") {
        const list = argument.children
          .toArray()
          .map((child) => compileSelector(child, namespaces, true));
        pseudo = [name === "not" ? "not" : "is", list];
        dynamic ??= list.find((selector) => selector.dynamic)?.dynamic;
        if (name !== "where") {
          const top = list
            .map((selector) => selector.score)
            .reduce((left, right) => (right > left ? right : left), 0);
          specificity[0] += Math.floor(top / specificityBase / specificityBase);
          specificity[1] += Math.floor(top / specificityBase) % specificityBase;
          specificity[2] += top % specificityBase;
        }
      } else {
        specificity[1]++;
        if (never.has(name)) pseudo = ["never"];
        else if (name === "link") pseudo = ["link"];
        else if (name === "root" || name === "first-of-type") pseudo = [name];
        else if (name === "focus-visible") {
          pseudo = ["focus"];
          dynamic = "focus";
        } else if (name === "dir") {
          pseudo = ["dir", argument.name.toLowerCase()];
          dynamic = "direction";
        } else if (name === "heading" && !argument) pseudo = ["heading"];
        else if (name === "heading")
          pseudo = ["level", argument.value.split(",").map((level) => Number(level.trim()))];
        else fail(`pseudo-class :${name}`);
      }
      (compound.pseudos ??= []).push(pseudo);
    } else if (part.type === "PseudoElementSelector") {
      pseudoElement += `::${part.name.toLowerCase()}`;
      specificity[2]++;
    } else fail(`selector part ${part.type}`);
  }
  finish();
  // A compound without a type selector matches the default namespace, except as the subject
  // of an :is()/:not() argument (jsdom's matchTypeSelector with ignoreDefaultNamespace).
  for (const [index, unit] of compounds.entries()) {
    if (!unit.type && !(nested && index === compounds.length - 1))
      unit.namespace = namespaceKeys.get(namespaces.get(""));
    delete unit.type;
  }
  const score =
    (specificity[0] * specificityBase + specificity[1]) * specificityBase + specificity[2];
  return {
    compounds,
    score,
    specificity,
    ...(pseudoElement && { pseudoElement }),
    ...(dynamic && { dynamic }),
  };
}

/** The candidate keys an element must produce for this selector's subject to match it. */
function subjectKeys(compound) {
  if (compound.pseudos?.some(([name]) => name === "never")) return [];
  const { namespace, name } = compound;
  if (name) return namespace ? [`${namespace}:${name}`] : fail(`any-namespace type ${name}`);
  if (!namespace) return ["*"];
  if (namespace !== "h") return [`${namespace}:*`];
  const attribute = compound.attributes?.[0];
  if (attribute && attribute[1] === null) return [`@${attribute[0]}`];
  for (const [kind, argument] of compound.pseudos ?? []) {
    if (kind === "link") return ["h:a", "h:area"];
    if (kind === "heading" || kind === "level") return headings.map((tag) => `h:${tag}`);
    if (kind === "is")
      return [...new Set(argument.flatMap((selector) => subjectKeys(selector.compounds.at(-1))))];
  }
  return ["h:*"];
}

function rulesOf(css) {
  const { parse, generate } = require("css-tree");
  const sheet = parse(css, { positions: false });
  const namespaces = new Map();
  const rules = [];
  const visit = (node) => {
    if (node.type === "Atrule" && node.name === "namespace") {
      const [first, second] = node.prelude.children.toArray();
      const uri = (second ?? first).value;
      namespaces.set(second ? first.name : "", uri);
    } else if (node.type === "Atrule" && node.name === "media") {
      // jsdom 31.0.1 evaluates (scripting) as true in every Window; no other condition appears.
      if (generate(node.prelude) !== "(scripting)") fail(`@media ${generate(node.prelude)}`);
      node.block.children.forEach(visit);
    } else if (node.type === "Rule") {
      rules.push({
        selectors: node.prelude.children
          .toArray()
          .map((selector) => compileSelector(selector, namespaces, false)),
        text: node.block.children
          .toArray()
          .map((declaration) => generate(declaration))
          .join(";"),
      });
    } else if (node.type !== "Comment") fail(`unexpected ${node.type}`);
  };
  sheet.children.forEach(visit);
  return rules;
}

function checkSpecificity(rules) {
  const { JSDOM } = require(reference);
  void JSDOM;
  const generated = require(`${reference}/lib/generated/default-stylesheet.js`);
  const { getSelectorSpecificity } = require(
    `${reference}/lib/jsdom/living/css/utils/selector-specificity.js`,
  );
  if (generated.rules.length !== rules.length) fail("rule count differs from jsdom's");
  for (const [index, rule] of rules.entries()) {
    const expected = generated.rules[index].selectors.map((selector) =>
      getSelectorSpecificity(selector).join(","),
    );
    const actual = rule.selectors.map((selector) => selector.specificity.join(","));
    if (expected.join(" ") !== actual.join(" "))
      fail(`rule ${index} specificity ${actual.join(" ")}, jsdom ${expected.join(" ")}`);
  }
}

const alternatives =
  "none auto 1px 2 10px hidden red center bold italic pointer scroll fixed absolute rtl uppercase underline 0.5 1s url(x.png) nowrap column wrap --x small-caps solid collapse start end both left right break-all clip contain strict isolate multiply sticky smooth manual stretch baseline space-between row dense hide always avoid balance fill stroke all inset round square circle lower-roman inside repeat-x cover border-box content-box horizontal vertical-rl x 45deg mixed upright sub".split(
    " ",
  );

/**
 * Per rule, the computed values jsdom gives an element the rule matches when nothing else
 * declares anything: probed as an inline block under three parents (unstyled; restyling every
 * inherited property a user-agent rule writes and each property this rule writes; the same at
 * the initial font size). A value equal under the first two is context-free; equal under the
 * first and third, it holds at the 16px font size every snapshot element has. Others are unsafe.
 * A null value resets the name: the declaration computes as if nothing declared it.
 */
function snapshotValues(rules) {
  const { JSDOM } = require(reference);
  const definitions = require(`${reference}/lib/generated/css-property-definitions.js`);
  const inherited = (name) => definitions[name]?.inherited === true;
  const { window } = new JSDOM(
    "<div id=p0><span id=a0></span><span id=n0></span></div><div id=p1><span id=a1></span><span id=n1></span></div><div id=p2><span id=a2></span><span id=n2></span></div><div><span id=d></span></div>",
  );
  const { document } = window;
  const byId = (id) => document.getElementById(id);
  const root = window.getComputedStyle(document.documentElement);
  const names = Array.from({ length: root.length }, (_, index) => root.item(index));
  const read = (id) => {
    const style = window.getComputedStyle(byId(id));
    return new Map(names.map((name) => [name, style.getPropertyValue(name)]));
  };
  const probe = byId("p0");
  const alternativeOf = new Map();
  const alternative = (name) => {
    if (alternativeOf.has(name)) return alternativeOf.get(name);
    probe.removeAttribute("style");
    const unset = window.getComputedStyle(probe).getPropertyValue(name);
    let found;
    for (const candidate of name === "font-size"
      ? ["20px"]
      : name === "color"
        ? ["rgb(1, 2, 3)"]
        : alternatives) {
      probe.style.setProperty(name, candidate);
      if (
        probe.style.getPropertyValue(name) !== "" &&
        window.getComputedStyle(probe).getPropertyValue(name) !== unset
      ) {
        found = candidate;
        break;
      }
      probe.style.removeProperty(name);
    }
    probe.removeAttribute("style");
    alternativeOf.set(name, found);
    return found;
  };
  // jsdom's specified longhands, in its order, are the declarations the cascade consumes.
  const declared = rules.map((rule) => {
    byId("a0").setAttribute("style", rule.text);
    const style = byId("a0").style;
    return Array.from({ length: style.length }, (_, index) => {
      const name = style.item(index);
      const value = style.getPropertyValue(name);
      return style.getPropertyPriority(name) === "important" ? [name, value, true] : [name, value];
    });
  });
  const written = declared.map((declarations) => declarations.map(([name]) => name));
  // css-user-agent.ts isUserAgentLonghand relies on every declared name having an initial value.
  for (const name of written.flat())
    if (definitions[name]?.initial == null) throw new Error(`No initial value for ${name}`);
  const varied = new Set(
    written.flatMap((names, index) =>
      rules[index].selectors.every((selector) => selector.dynamic) ? [] : names.filter(inherited),
    ),
  );
  const restyle = (names, fontSize) =>
    [...new Set([...varied, ...names])]
      .map((name) => [name, name === "font-size" ? fontSize : alternative(name)])
      .filter(([, value]) => value !== undefined)
      .map(([name, value]) => `${name}: ${value}`)
      .join("; ");
  // Every longhand declared below the rule shows which names the rule overrides.
  const sheet = document.createElement("style");
  sheet.textContent = `#d { ${names
    .filter((name) => name !== "writing-mode" && name !== "direction")
    .map((name) => [name, alternative(name)])
    .filter(([, value]) => value !== undefined)
    .map(([name, value]) => `${name}: ${value}`)
    .join("; ")} }`;
  document.head.append(sheet);
  const underlying = read("d");
  return rules.map((rule, index) => {
    const declarations = declared[index];
    if (rule.selectors.every((selector) => selector.pseudoElement))
      return { declarations, values: [] };
    byId("d").setAttribute("style", rule.text);
    const overridden = read("d");
    byId("p1").setAttribute("style", restyle(written[index], "20px"));
    byId("p2").setAttribute("style", restyle(written[index], "16px"));
    for (const id of ["a0", "a1", "a2"]) byId(id).setAttribute("style", rule.text);
    const [a, b, c, na, nb, pa, pb] = ["a0", "a1", "a2", "n0", "n1", "p0", "p1"].map(read);
    const style = byId("a0").style;
    const values = [];
    const unsafe = [];
    let initialFontSize = false;
    for (const name of names) {
      const declared =
        written[index].includes(name) || overridden.get(name) !== underlying.get(name);
      if (!declared && a.get(name) === na.get(name) && b.get(name) === nb.get(name)) continue;
      const important = style.getPropertyPriority(name) === "important";
      const push = (value) => values.push(important ? [name, value, true] : [name, value]);
      const specified = declarations.find(([declaredName]) => declaredName === name)?.[1];
      // A declared inherit takes the parent's value even where no probe parent varies it.
      if (specified === "inherit") {
        push({ inherit: true });
        continue;
      }
      // A non-inherited declaration that computes as its unset value only hides lower rules.
      if (
        declared &&
        !inherited(name) &&
        a.get(name) === na.get(name) &&
        b.get(name) === nb.get(name)
      ) {
        push(null);
        continue;
      }
      if (name !== "font-size" && a.get(name) === b.get(name)) {
        push(a.get(name));
        continue;
      }
      const relative = relativeValue(name, specified, a, b, pa, pb);
      if (relative !== undefined) push(relative);
      else if (name !== "font-size" && a.get(name) === c.get(name)) {
        // Holds at the initial font size only.
        push(a.get(name));
        initialFontSize = true;
      } else unsafe.push(name);
    }
    return {
      declarations,
      values,
      ...(initialFontSize && { initialFontSize: true }),
      ...(unsafe.length && { unsafe, ...(unsafe.some(inherited) && { inheritedUnsafe: true }) }),
    };
  });
}

/** jsdom's serialization of a computed length: six significant digits. */
const pixels = (value) => `${Number(value.toPrecision(6))}px`;

// jsdom's relative font weights (resolve.js, font-weight).
function relativeWeight(keyword, inheritedWeight) {
  if (keyword === "bolder")
    return inheritedWeight > 900
      ? inheritedWeight
      : inheritedWeight < 350
        ? 400
        : inheritedWeight < 550
          ? 700
          : 900;
  return inheritedWeight < 100
    ? inheritedWeight
    : inheritedWeight < 550
      ? 100
      : inheritedWeight < 750
        ? 400
        : 700;
}

/**
 * A value the snapshot computes from the element's or its parent's values, checked against jsdom
 * under two parents: the parent's value (inherit), a factor of the parent's font size, a relative
 * weight, or a factor of the element's own font size. Undefined when none reproduces both.
 */
function relativeValue(name, specified, a, b, pa, pb) {
  const size = (map) => Number.parseFloat(map.get("font-size"));
  if (a.get(name) === pa.get(name) && b.get(name) === pb.get(name) && pa.get(name) !== pb.get(name))
    return { inherit: true };
  if (name === "font-size") {
    const factor =
      specified === "larger"
        ? 1.2
        : specified === "smaller"
          ? 1 / 1.2
          : /^[\d.]+em$/.test(specified ?? "")
            ? Number.parseFloat(specified)
            : /^[\d.]+%$/.test(specified ?? "")
              ? Number.parseFloat(specified) / 100
              : undefined;
    return factor !== undefined &&
      pixels(factor * size(pa)) === a.get(name) &&
      pixels(factor * size(pb)) === b.get(name)
      ? { em: factor }
      : undefined;
  }
  if (name === "font-weight") {
    if (specified !== "bolder" && specified !== "lighter") return;
    const weight = (map) => Number(map.get("font-weight"));
    return String(relativeWeight(specified, weight(pa))) === a.get(name) &&
      String(relativeWeight(specified, weight(pb))) === b.get(name)
      ? { weight: specified }
      : undefined;
  }
  if (!/^-?[\d.]+px$/.test(a.get(name))) return;
  const factor = Number((Number.parseFloat(a.get(name)) / size(a)).toPrecision(6));
  return pixels(factor * size(a)) === a.get(name) && pixels(factor * size(b)) === b.get(name)
    ? { em: factor }
    : undefined;
}

/** The table src/css-user-agent-rules.ts holds, derived from jsdom's installed default stylesheet. */
export function userAgentTable(css = readFileSync(sheetPath, "utf8")) {
  const rules = rulesOf(css);
  checkSpecificity(rules);
  const snapshots = snapshotValues(rules);
  const index = {};
  for (const [ruleIndex, rule] of rules.entries())
    for (const [selectorIndex, selector] of rule.selectors.entries())
      for (const key of subjectKeys(selector.compounds.at(-1)))
        (index[key] ??= []).push(ruleIndex * 256 + selectorIndex);
  const strip = ({ compounds, score, pseudoElement, dynamic }) => ({
    compounds: compounds.map((compound) => ({
      ...compound,
      ...(compound.pseudos && {
        pseudos: compound.pseudos.map(([kind, argument]) =>
          kind === "is" || kind === "not"
            ? [kind, argument.map(strip)]
            : argument === undefined
              ? [kind]
              : [kind, argument],
        ),
      }),
    })),
    specificity: score,
    ...(pseudoElement && { pseudoElement }),
    ...(dynamic && { dynamic }),
  });
  return {
    rules: rules.map((rule, ruleIndex) => ({
      selectors: rule.selectors.map(strip),
      ...snapshots[ruleIndex],
    })),
    index,
  };
}

const header = `// Generated by scripts/generate-user-agent-rules.mjs from jsdom 31.0.1's
// lib/jsdom/browser/default-stylesheet.css. Do not edit: rerun the script after a jsdom upgrade;
// test/css-user-agent-rules.test.ts fails while this table differs from the installed sheet.
//
// jsdom: Copyright (c) 2010 Elijah Insua. CSS implementation derived from cdoublev/css:
// Copyright (c) Guillaume Lebas. Used under the MIT License:
//
// Permission is hereby granted, free of charge, to any person obtaining a copy of this software
// and associated documentation files (the "Software"), to deal in the Software without
// restriction, including without limitation the rights to use, copy, modify, merge, publish,
// distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the
// Software is furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all copies or
// substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING
// BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
// NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
// DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
import type { UserAgentTable } from "./css-user-agent.js";

// Parsed on first use, so loading the module costs one string.
const source =
`;

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const target = fileURLToPath(new URL("../src/css-user-agent-rules.ts", import.meta.url));
  const json = JSON.stringify(userAgentTable());
  writeFileSync(
    target,
    `${header}  '${json.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}';\n\nlet table: UserAgentTable | undefined;\n/** The preprocessed default stylesheet. */\nexport function userAgentTable(): UserAgentTable {\n  return (table ??= JSON.parse(source) as UserAgentTable);\n}\n`,
  );
}
