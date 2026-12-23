import { ARTIFACT_STYLE_LINK } from "@farstep/design/Artifact";
import type { PageContent } from "./Explain.ts";

/**
 * The page of an explanation. Farstep draws it, so every one looks and works the same and a
 * small model can write one: the agent gives only the content (Explain.ts). All text goes into
 * the page as data and is set as text, never as markup.
 */

const STYLE = `
.lead{font-size:17px;line-height:1.5;color:var(--ink-2)}
.facts{display:flex;flex-wrap:wrap;gap:4px 16px;color:var(--ink-3);font-size:13px}
code{padding:1px 5px;border-radius:5px;background:var(--sunken);box-shadow:inset 0 0 0 1px var(--line);overflow-wrap:anywhere}
.map{position:relative;display:grid;gap:44px;padding:28px 16px;border:1px solid var(--line);border-radius:14px;background:var(--sunken)}
.row{position:relative;display:flex;flex-wrap:wrap;justify-content:center;gap:16px 40px}
.map svg{position:absolute;inset:0;width:100%;height:100%;max-width:none;pointer-events:none}
.map path{fill:none;stroke:var(--ink-3);stroke-width:1.25;opacity:.55;transition:opacity .2s}
.map marker path{fill:var(--ink-3);stroke:none;opacity:1}
.map .on{stroke:var(--accent);stroke-width:2;opacity:1}.map marker .tip{fill:var(--accent)}
.map.busy path:not(.on,marker path){opacity:.18}
.node{display:grid;justify-items:start;gap:3px;height:auto;max-width:210px;min-height:52px;padding:10px 14px;border-radius:11px;white-space:normal;text-align:start;line-height:1.3}
.node small{display:flex;align-items:center;gap:6px;font-size:12px;font-weight:400}
.dot{width:7px;height:7px;flex:none;border-radius:9px;box-shadow:inset 0 0 0 1.5px var(--ink-3)}
.dot.new{background:var(--green);box-shadow:none}.dot.changed{background:var(--blue);box-shadow:none}
.map.busy .node:not(.on){color:var(--ink-3)}
.node.on,.node.on:hover{border-color:var(--accent);background:var(--raised);box-shadow:0 0 0 1px var(--accent)}
.now{display:grid;gap:14px;padding-top:4px}
.now .bar{min-height:36px}
.say{font-size:16px;max-width:68ch}
.uses{display:grid;gap:4px;margin:0;padding:0;list-style:none;color:var(--ink-2);font-size:14px}
figure{min-width:0;margin:0;overflow:hidden;border:1px solid var(--line);border-radius:10px;background:var(--sunken)}
figcaption{padding:7px 12px;border-bottom:1px solid var(--line);color:var(--ink-3);font:400 12px/1.4 var(--mono);overflow-wrap:anywhere}
figure pre{padding:8px 0;border-radius:0;background:none;font-size:12.5px;line-height:1.6}
.line{display:block;min-width:max-content;padding-inline:0 14px;white-space:pre}
.line::before{content:attr(data-n);display:inline-block;width:52px;margin-inline-end:12px;padding-inline-end:10px;border-inline-end:2px solid transparent;color:var(--ink-3);text-align:end}
.line.added::before{border-color:var(--green)}.line.removed::before{border-color:var(--red)}
details{border-bottom:1px solid var(--line)}details:first-of-type{border-top:1px solid var(--line)}
summary{display:flex;gap:12px;padding:13px 0;cursor:pointer;list-style:none}summary::-webkit-details-marker{display:none}
summary::after{content:"";width:7px;height:7px;flex:none;margin:7px 4px 0 auto;border:solid var(--ink-3);border-width:0 1.5px 1.5px 0;transform:rotate(45deg);transition:transform .15s}
details[open]>summary::after{transform:rotate(-135deg)}
.open{display:grid;gap:12px;padding:0 0 18px}
.pair{display:grid;min-width:0;flex:1;grid-template-columns:1fr 1fr;gap:6px 28px}
.pair>*{min-width:0}.pair b,.open b{display:block;color:var(--ink-3);font-size:12.5px;font-weight:500}
blockquote{margin:0;padding-inline-start:14px;border-inline-start:2px solid var(--track);color:var(--ink-2)}
.files td{padding-block:7px;overflow-wrap:anywhere}
.amount{display:block;height:5px;min-width:2px;border-radius:5px;background:var(--ink-3)}
.key{display:flex;flex-wrap:wrap;gap:6px 18px;color:var(--ink-3);font-size:13px}.key span{display:flex;align-items:center;gap:7px}
@media(max-width:560px){.map{gap:32px;padding:18px 8px}.row{gap:12px}.node{max-width:148px;padding:8px 11px;font-size:13px}.pair{grid-template-columns:1fr}.amounts{display:none}}
`;

/** The page's own code. It reads the content from the page, and builds elements from it. */
const SCRIPT = `
const page = JSON.parse(document.getElementById("content").textContent);
const main = document.querySelector("main");
const el = (tag, attributes = {}, ...children) => {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes))
    if (name.startsWith("on")) node.addEventListener(name.slice(2), value);
    else if (value !== false && value !== null) node.setAttribute(name, value === true ? "" : value);
  node.append(...children.flat().filter((child) => child !== null));
  return node;
};
// Text with names in backticks.
const words = (text) => text.split(/(\`[^\`\\n]+\`)/).map((part) =>
  part.length > 2 && part.startsWith("\`") && part.endsWith("\`") ? el("code", {}, part.slice(1, -1)) : part);
const nameOf = (id) => page.parts.find((part) => part.id === id)?.name ?? id;
const STATES = { new: "New", changed: "Changed", same: "Not changed" };
const isChange = page.files.length > 0;

const figure = (code) => el("figure", {},
  el("figcaption", {}, code.path + ":" + code.from + (code.removed ? " (before the change)" : "")),
  el("pre", { tabindex: "0", "aria-label": "Code from " + code.path }, code.lines.map((line, index) =>
    el("span", {
      class: "line" + (code.removed ? " removed" : code.added.includes(code.from + index) ? " added" : ""),
      "data-n": code.from + index,
    }, line + "\\n"))));

/* The head */
main.append(
  el("header", {},
    el("h1", {}, page.title),
    el("p", { class: "lead" }, words(page.summary)),
    el("div", { class: "facts", style: "margin-top:14px" },
      el("span", {}, page.repository),
      el("span", {}, "Commit " + page.head.slice(0, 7)),
      isChange ? el("span", {}, page.total.files + (page.total.files === 1 ? " file" : " files") + ", " + page.total.additions + " lines added, " + page.total.deletions + " removed") : null)));

/* The picture */
const SVG = "http://www.w3.org/2000/svg";
const svg = document.createElementNS(SVG, "svg");
svg.setAttribute("aria-hidden", "true");
const nodes = new Map();
const map = el("div", { class: "map" }, svg);
const rows = [...new Set(page.parts.map((part) => part.row))].sort((a, b) => a - b);
for (const row of rows)
  map.append(el("div", { class: "row" }, page.parts.filter((part) => part.row === row).map((part) => {
    const node = el("button", { type: "button", class: "node", onclick: () => show({ part: part.id }) },
      part.name,
      isChange ? el("small", { class: "muted" }, el("i", { class: "dot " + part.state }), STATES[part.state]) : null);
    nodes.set(part.id, node);
    return node;
  })));

// The arrows of the links, and those that only a walk uses.
const edges = new Map(page.links.map((link) => [link.from + ">" + link.to, link]));
for (const flow of page.flows) for (const step of flow.steps)
  if (step.to && step.to !== step.part && !edges.has(step.part + ">" + step.to))
    edges.set(step.part + ">" + step.to, { from: step.part, to: step.to, does: "", walk: true });

const lines = new Map();
const draw = () => {
  const box = map.getBoundingClientRect();
  svg.innerHTML = '<defs><marker id="end" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 8 4 0 8z"/></marker><marker id="end-on" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="5" markerHeight="5" orient="auto-start-reverse"><path class="tip" d="M0 0 8 4 0 8z"/></marker></defs>';
  lines.clear();
  for (const [key, { from, to, walk }] of edges) {
    const a = nodes.get(from).getBoundingClientRect();
    const b = nodes.get(to).getBoundingClientRect();
    if (from === to) continue;
    const x = (rect) => rect.left - box.left + rect.width / 2;
    const top = (rect) => rect.top - box.top;
    // Two arrows between the same parts stand apart.
    const shift = edges.has(to + ">" + from) ? (from < to ? -9 : 9) : 0;
    let d;
    if (Math.abs(a.top - b.top) < a.height) {
      const right = a.left < b.left;
      const y = top(a) + Math.min(a.height, b.height) / 2 + shift;
      const start = (right ? a.right : a.left) - box.left;
      const end = (right ? b.left - 3 : b.right + 3) - box.left;
      d = "M" + start + " " + y + " L" + end + " " + y;
    } else {
      const down = a.top < b.top;
      const y1 = top(a) + (down ? a.height : 0);
      const y2 = top(b) + (down ? -3 : b.height + 3);
      const middle = (y1 + y2) / 2;
      d = "M" + (x(a) + shift) + " " + y1 + " C" + (x(a) + shift) + " " + middle + " " + (x(b) + shift) + " " + middle + " " + (x(b) + shift) + " " + y2;
    }
    const path = document.createElementNS(SVG, "path");
    path.setAttribute("d", d);
    path.dataset.walk = walk ? "1" : "";
    svg.append(path);
    lines.set(key, path);
  }
  light();
};

let at = { flow: 0, step: 0 };
const light = () => {
  const step = at.part === undefined ? page.flows[at.flow].steps[at.step] : null;
  // A step that names no second part lights the arrow that leads to it from the step before.
  const before = step ? page.flows[at.flow].steps[at.step - 1]?.part : undefined;
  const came = (from, to) => (step.to ?? step.part) === step.part && before !== step.part &&
    ((from === before && to === step.part) || (to === before && from === step.part));
  const on = step ? [step.part, step.to].filter(Boolean) : [at.part];
  for (const [id, node] of nodes) {
    node.classList.toggle("on", on.includes(id));
    if (on.includes(id)) node.setAttribute("aria-current", "true"); else node.removeAttribute("aria-current");
  }
  map.classList.add("busy");
  for (const [key, path] of lines) {
    const [from, to] = key.split(">");
    const lit = step ? (step.part === from && step.to === to) || came(from, to) : from === at.part || to === at.part;
    path.classList.toggle("on", lit);
    path.style.display = path.dataset.walk && !lit ? "none" : "";
    path.setAttribute("marker-end", lit ? "url(#end-on)" : "url(#end)");
  }
};

const now = el("div", { class: "now", "aria-live": "polite" });
const tabs = el("div", { class: "tabs", role: "group", "aria-label": "Walks through the picture" },
  page.flows.map((flow, index) => el("button", { type: "button", onclick: () => show({ flow: index, step: 0 }) }, flow.name)));

const show = (next) => {
  const focus = document.activeElement?.dataset?.go;
  at = next.part === undefined ? next : { ...at, part: next.part };
  [...tabs.children].forEach((tab, index) => tab.setAttribute("aria-pressed", String(at.part === undefined && at.flow === index)));
  if (at.part === undefined) {
    const { steps } = page.flows[at.flow];
    const step = steps[at.step];
    const go = (by) => () => show({ flow: at.flow, step: at.step + by });
    now.replaceChildren(
      el("div", { class: "bar" },
        el("span", { class: "grow muted" }, "Step " + (at.step + 1) + " of " + steps.length + ": " + nameOf(step.part) + (step.to && step.to !== step.part ? " to " + nameOf(step.to) : "")),
        el("button", { type: "button", "data-go": "back", disabled: at.step === 0, onclick: go(-1) }, "Back"),
        el("button", { type: "button", "data-go": "next", class: "primary", disabled: at.step === steps.length - 1, onclick: go(1) }, "Next")),
      el("p", { class: "say" }, words(step.text)),
      figure(step.code));
  } else {
    const part = page.parts.find((item) => item.id === at.part);
    const uses = page.links.filter((link) => link.from === part.id || link.to === part.id);
    now.replaceChildren(
      el("div", { class: "bar" },
        el("h3", {}, part.name),
        el("button", { type: "button", class: "quiet", onclick: () => show({ flow: at.flow, step: at.step }) }, "Back to the walk")),
      el("p", { class: "say" }, words(part.does)),
      uses.length === 0 ? "" : el("ul", { class: "uses" }, uses.map((link) =>
        el("li", {}, nameOf(link.from) + " → " + nameOf(link.to) + ": ", words(link.does)))),
      ...part.code.map(figure));
  }
  if (focus) now.querySelector('[data-go="' + focus + '"]:not(:disabled)')?.focus();
  light();
};

main.append(el("section", {},
  el("h2", {}, "How it works"),
  tabs,
  map,
  isChange ? el("div", { class: "key" }, el("span", {}, "Select a part to see what it does."), el("span", {}, "A green line beside the code marks what this change added.")) : el("p", { class: "muted" }, "Select a part to see what it does."),
  now));

const fold = (head, ...body) => el("details", {}, el("summary", {}, head), el("div", { class: "open" }, ...body));
const titled = (title, text) => el("div", {}, el("b", {}, title), words(text));

if (page.differences.length > 0) main.append(el("section", {},
  el("h2", {}, "What is different"),
  el("div", {}, page.differences.map((item) =>
    fold(el("div", { class: "pair" }, titled("Before", item.before), titled("Now", item.after)), figure(item.code))))));

if (page.choices.length > 0) main.append(el("section", {},
  el("h2", {}, "Choices and what they cost"),
  el("div", {}, page.choices.map((item) =>
    fold(el("div", { style: "min-width:0;flex:1" }, words(item.choice)),
      el("div", { class: "pair" }, titled("Gain", item.gain), titled("Cost", item.cost)),
      item.reason === null
        ? null
        : el("div", {}, el("b", {}, "In the author's words"), el("blockquote", {}, item.reason)),
      figure(item.code))))));

if (page.check.length > 0) main.append(el("section", {},
  el("h2", {}, "Look at these before you merge"),
  el("div", {}, page.check.map((item) =>
    fold(el("div", { style: "min-width:0;flex:1" }, words(item.text)), figure(item.code))))));

if (isChange) {
  const size = (file) => file.additions + file.deletions;
  const most = Math.max(1, ...page.files.map(size));
  main.append(el("section", {}, fold(el("h2", { style: "flex:1" }, "Files by size of the change"),
    el("table", { class: "files" }, el("tbody", {}, page.files.map((file) => el("tr", {},
      el("td", { class: "mono" }, file.path),
      el("td", { class: "amounts", style: "width:26%" }, el("span", { class: "amount", style: "width:" + (size(file) / most) * 100 + "%" })),
      el("td", { class: "num" }, "+" + file.additions + " −" + file.deletions))))),
    page.total.files > page.files.length ? el("p", { class: "muted" }, (page.total.files - page.files.length) + " smaller files are not listed.") : null)));
}

main.append(el("p", { class: "muted" }, "An agent wrote the text. Farstep copied the code from commit " + page.head.slice(0, 7) + (isChange ? ", and took new and changed from its diff." : ".")));

show({ flow: 0, step: 0 });
draw();
new ResizeObserver(draw).observe(map);
document.fonts?.ready.then(draw);
`;

/** JSON that can stand in a script element: no text in it can end the element. */
const inScript = (content: PageContent) => JSON.stringify(content).replaceAll("<", "\\u003c");

const escaped = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

export const render = (content: PageContent) => `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<title>${escaped(content.title)}</title>
${ARTIFACT_STYLE_LINK}
<style>${STYLE}</style>
</head>
<body>
<main></main>
<script type="application/json" id="content">${inScript(content)}</script>
<script type="module">${SCRIPT}</script>
</body>
</html>
`;
