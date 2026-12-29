import {
  ARTIFACT_SANDBOX,
  type ArtifactDataReply,
  sandboxDocument,
} from "@farstep/contract/Artifact";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/**
 * Opens an artifact in a real browser before a person does. The document made here frames the
 * page as the app does (same sandbox, same policy) at two widths, answers its bridge from a
 * copy of its saved data, does the agent's steps in it, and leaves what happened in the
 * element RESULT_ID. Browser Run loads the document and returns it (Project.ts).
 *
 * An agent also uses a finished page this way. What the page then saved comes back as
 * `changes`, and the project keeps them when the agent wants that.
 */

const RESULT_ID = "farstep-check";

/** What the browser waits for: the element is filled. */
export const RESULT_SELECTOR = `#${RESULT_ID}[data-done]`;

/** A phone, and the panel of a wide window. */
const WIDTHS = [400, 1000] as const;

/** How long a page gets to show itself, and then its script to end. */
const SETTLE_MS = 900;

const SCRIPT_MS = 8000;

/** The most characters of the page's text, and of what the script returned. */
const TEXT_LIMIT = 3000;

/** The most steps in one go. */
export const STEP_LIMIT = 30;

/** One thing a person does on a page. `target` is what they see on it, or a CSS selector. */
export const Step = Schema.Struct({
  action: Schema.Literals(["click", "type", "choose", "press", "wait"]),
  target: Schema.optional(Schema.String),
  /** The text to type, the option to choose, the key to press, or the milliseconds to wait. */
  value: Schema.optional(Schema.String),
});

export type Step = typeof Step.Type;

/** What a page did to its saved data: a value, or null for a key it deleted. */
const Change = Schema.Struct({ key: Schema.String, json: Schema.NullOr(Schema.String) });

const View = Schema.Struct({
  width: Schema.Number,
  /** The page never answered: its code runs without end, or a tag of it is not closed. */
  stuck: Schema.Boolean,
  faults: Schema.Array(
    Schema.Struct({ kind: Schema.Literals(["script", "load"]), text: Schema.String }),
  ),
  /** The width that the content needs, and the element that needs the most. */
  needs: Schema.Number,
  widest: Schema.String,
  empty: Schema.Boolean,
  text: Schema.String,
  /** What the agent's script returned, or why it failed. */
  script: Schema.NullOr(Schema.Struct({ ok: Schema.Boolean, text: Schema.String })),
  /** The step that could not be done, and why. The steps after it were not done. */
  failedStep: Schema.NullOr(Schema.String),
  /** What a person can click or fill in, such as `button "Add"`. */
  controls: Schema.Array(Schema.String),
  changes: Schema.Array(Change),
});

export type View = typeof View.Type;

const Views = Schema.fromJsonString(Schema.Array(View));

/** Text for a script element: no "<", so nothing in it can close the element. */
const literal = (value: Schema.Json) => JSON.stringify(value).replaceAll("<", "\\u003c");

/** Runs in the page's frame, after the page: uses it, then says what it shows. */
const PROBE = `(() => {
  const clip = (text) => String(text).slice(0, ${TEXT_LIMIT});
  const pause = (ms) => new Promise((done) => setTimeout(done, ms));
  const tidy = (text) => String(text || "").replace(/\\s+/g, " ").trim();
  const CONTROL = "a[href],button,input:not([type=hidden]),select,textarea,summary,[contenteditable=true],[role=button],[role=tab],[role=checkbox],[role=switch],[draggable=true]";
  const visible = (element) => element.checkVisibility() && element.getClientRects().length > 0;
  const nameOf = (element) => tidy(
    element.getAttribute("aria-label") ||
    (element.labels && [...element.labels].map((label) => {
      const copy = label.cloneNode(true);
      copy.querySelectorAll("input,select,textarea,button").forEach((inner) => inner.remove());
      return copy.textContent;
    }).join(" ")) ||
    (/^(INPUT|SELECT|TEXTAREA)$/.test(element.tagName) ? (/^(submit|button)$/.test(element.type) ? element.value : "") : element.innerText) ||
    element.placeholder || element.title || element.name || element.id);
  const kindOf = (element) => {
    const tag = element.tagName;
    if (tag === "INPUT") return element.type;
    return tag === "A" ? "link" : tag === "SELECT" ? "select" : tag === "TEXTAREA" ? "text" : element.getAttribute("role") || tag.toLowerCase();
  };
  const all = () => [...document.querySelectorAll(CONTROL)].filter(visible);
  const lines = () => { const times = new Map(); return all().map((element) => {
    const kind = kindOf(element);
    const name = nameOf(element).slice(0, 80);
    const same = name.toLowerCase();
    const count = (times.get(same) || 0) + 1;
    times.set(same, count);
    const state = /^(checkbox|radio)$/.test(kind) ? (element.checked ? " (on)" : " (off)")
      : kind === "select" ? " = " + JSON.stringify(tidy(element.selectedOptions[0] && element.selectedOptions[0].text)) + ", options: " + [...element.options].slice(0, 12).map((option) => tidy(option.text)).join(" | ")
      : "value" in element && kind !== "button" && kind !== "submit" && element.value ? " = " + JSON.stringify(element.value.slice(0, 60)) : "";
    return kind + " " + JSON.stringify(count === 1 ? name : name + " #" + count) + state + (element.disabled ? " (disabled)" : "");
  }); };
  const find = (target) => {
    const wanted = tidy(target).toLowerCase();
    const place = /^(.*?)\\s*#(\\d+)$/.exec(tidy(target));
    const named = (text, same) => all().filter((element) => {
      const name = nameOf(element).toLowerCase();
      return same ? name === text : name.includes(text);
    });
    const exact = named(wanted, true);
    if (exact.length > 0) return exact[0];
    if (place) {
      const same = named(place[1].toLowerCase(), true);
      if (same[place[2] - 1]) return same[place[2] - 1];
    }
    try {
      const chosen = [...document.querySelectorAll(target)].find(visible);
      if (chosen) return chosen;
    } catch {}
    const near = named(wanted, false);
    if (near.length > 0) return near[0];
    const text = [...document.body.querySelectorAll("*")].filter((element) => visible(element) && tidy(element.innerText).toLowerCase() === wanted);
    if (text.length > 0) return text[text.length - 1];
    throw new Error("nothing on the artifact is named " + JSON.stringify(target));
  };
  const fill = (element, value) => {
    element.focus();
    if (element.isContentEditable) element.textContent = value;
    else {
      const own = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(element), "value");
      if (!own || !own.set) throw new Error("this is not a field");
      own.set.call(element, value);
    }
    element.dispatchEvent(new InputEvent("input", { bubbles: true, data: value }));
    element.dispatchEvent(new Event("change", { bubbles: true }));
  };
  const press = (element, key) => {
    const options = { key, code: key.length === 1 ? "Key" + key.toUpperCase() : key, bubbles: true, cancelable: true };
    const go = element.dispatchEvent(new KeyboardEvent("keydown", options));
    element.dispatchEvent(new KeyboardEvent("keyup", options));
    if (go && key === "Enter" && element.form && element.tagName === "INPUT") element.form.requestSubmit();
  };
  const act = async ({ action, target, value }) => {
    if (action === "wait") return pause(Math.min(3000, Number(value) || 300));
    if (action === "press") {
      if (!value) throw new Error("give the key as value");
      return press(target ? find(target) : document.activeElement || document.body, value);
    }
    if (!target) throw new Error("give a target");
    const element = find(target);
    if (element.disabled) throw new Error(JSON.stringify(target) + " is disabled");
    element.scrollIntoView({ block: "center" });
    if (action === "click") {
      for (const type of ["pointerdown", "mousedown", "pointerup", "mouseup"])
        element.dispatchEvent(new (type.startsWith("p") ? PointerEvent : MouseEvent)(type, { bubbles: true, cancelable: true }));
      if (element.focus) element.focus();
      return element.click();
    }
    if (action === "choose" && element.tagName === "SELECT") {
      const option = [...element.options].find((one) => tidy(one.text).toLowerCase() === tidy(value).toLowerCase() || one.value === value);
      if (!option) throw new Error(JSON.stringify(target) + " has no option " + JSON.stringify(value));
      return fill(element, option.value);
    }
    fill(element, value === undefined ? "" : value);
  };
  window.addEventListener("message", async (event) => {
    if (event.source !== window.parent || !event.data || event.data.farstepProbe !== 1) return;
    let script = null, failedStep = null;
    for (const [index, step] of event.data.steps.entries()) {
      try {
        await act(step);
        await pause(120);
      } catch (error) {
        failedStep = "Step " + (index + 1) + " (" + step.action + "): " + error.message;
        break;
      }
    }
    if (event.data.steps.length > 0) await pause(300);
    if (event.data.script !== null) {
      try {
        const Run = Object.getPrototypeOf(async () => {}).constructor;
        const value = await new Run(event.data.script)();
        script = { ok: true, text: clip(value === undefined ? "undefined" : JSON.stringify(value)) };
      } catch (error) {
        script = { ok: false, text: clip((error && error.message) || error) };
      }
    }
    const root = document.documentElement;
    const body = document.body;
    let far = innerWidth + 1, widest = "";
    const scrolls = (element) => {
      for (let up = element.parentElement; up && up !== body && up !== root; up = up.parentElement)
        if (getComputedStyle(up).overflowX !== "visible") return true;
      return false;
    };
    for (const element of body.querySelectorAll("*")) {
      const right = element.getBoundingClientRect().right;
      if (right > far && !scrolls(element)) {
        far = right;
        widest = "<" + element.tagName.toLowerCase() + (element.id ? " id=" + element.id : "") +
          (typeof element.className === "string" && element.className ? " class=" + element.className : "") + ">";
      }
    }
    const text = body.innerText.trim();
    window.parent.postMessage({ farstepProbe: 1, view: {
      needs: root.scrollWidth, widest: widest.slice(0, 120), text: clip(text), script, failedStep, controls: lines().slice(0, 60),
      empty: text === "" && !body.querySelector("canvas,svg,img,input,button,video"),
    } }, "*");
  });
})();`;

/** Runs around the frames, where the app stands: plays the app's side of the bridge. */
const HOST = `(() => {
  const open = (width) => new Promise((resolve) => {
    const data = new Map(input.data.map(({ key, value }) => [key, value]));
    const faults = [], changes = [];
    const frame = document.createElement("iframe");
    const answers = {
      "data.get": ({ key }) => data.has(key) ? data.get(key) : null,
      "data.set": ({ key, json }) => { data.set(key, JSON.parse(json)); changes.push({ key, json }); return null; },
      "data.delete": ({ key }) => { data.delete(key); changes.push({ key, json: null }); return null; },
      "data.list": ({ prefix = "", after }) => ({
        items: [...data].filter(([key]) => key.startsWith(prefix) && (!after || key > after))
          .sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, value]) => ({ key, value, at: Date.now() })),
        next: null,
      }),
      "project.get": () => ({ name: "Project", threads: [], issues: [] }),
      "tools.list": () => [],
    };
    const end = (view) => { frame.remove(); resolve({ width, faults, changes, ...view }); };
    const late = setTimeout(() => end({
      stuck: true, needs: 0, widest: "", empty: false, text: "", script: null, failedStep: null, controls: [],
    }), ${SETTLE_MS + SCRIPT_MS + 1500});
    window.addEventListener("message", (event) => {
      if (event.source !== frame.contentWindow || !event.data) return;
      const message = event.data;
      if (message.farstepProbe === 1) {
        clearTimeout(late);
        return setTimeout(() => end({ stuck: false, ...message.view }), 100);
      }
      if (message.farstep !== 1) return;
      if (message.fault) return faults.push(message.fault);
      const answer = answers[message.op];
      frame.contentWindow.postMessage(answer
        ? { farstep: 1, id: message.id, ok: true, value: answer(message.params) }
        : { farstep: 1, id: message.id, ok: false, code: "denied", message: "Not while Farstep checks the artifact." }, "*");
    });
    frame.setAttribute("sandbox", input.sandbox);
    frame.style.cssText = "border:0;display:block;height:800px;width:" + width + "px";
    frame.srcdoc = input.html;
    document.body.append(frame);
    setTimeout(() => frame.contentWindow.postMessage({ farstepProbe: 1, script: input.script, steps: input.steps }, "*"), ${SETTLE_MS});
  });
  Promise.all(input.widths.map(open)).then((views) => {
    const out = document.getElementById("${RESULT_ID}");
    out.textContent = encodeURIComponent(JSON.stringify(views));
    out.dataset.done = "1";
  });
})();`;

export interface Input {
  readonly html: string;
  /** The answer of a `list` of the page's saved data. */
  readonly data: ArtifactDataReply;
  readonly use?: Use | undefined;
}

/** What an agent does on the page: steps first, then JavaScript, as the body of an async function. */
export interface Use {
  readonly steps: ReadonlyArray<Step>;
  readonly script: string | null;
}

const Items = Schema.fromJsonString(
  Schema.Struct({
    items: Schema.Array(Schema.Struct({ key: Schema.String, value: Schema.Json })),
  }),
);

/** The document for the browser. */
export const checkDocument = ({ html, data, use }: Input) => {
  const saved = data.ok ? Option.getOrNull(Schema.decodeUnknownOption(Items)(data.json)) : null;

  const input = {
    html: `${sandboxDocument(html)}<script>${PROBE}</script>`,
    data: (saved?.items ?? []).map(({ key, value }) => ({ key, value })),
    // With no one to answer it, a dialog would stop the page: here it returns at once.
    sandbox: ARTIFACT_SANDBOX.replace("allow-modals ", ""),
    script: use?.script ?? null,
    steps: (use?.steps ?? []).map(({ action, target, value }) => ({
      action,
      ...(target === undefined ? undefined : { target }),
      ...(value === undefined ? undefined : { value }),
    })),
    // Its steps are done once: what the page saves in them is kept or not, but never twice.
    widths: use === undefined ? [...WIDTHS] : [WIDTHS[1]],
  };

  return `<!DOCTYPE html><meta charset="utf-8"><body><pre id="${RESULT_ID}"></pre><script>const input=${literal(input)};${HOST}</script></body>`;
};

/** What the browser left in the document, or null when it did not come to an end. */
export const viewsIn = (document: string): ReadonlyArray<View> | null => {
  const found = new RegExp(`id="${RESULT_ID}"[^>]*>([^<]+)<`).exec(document)?.[1];

  if (found === undefined) return null;

  try {
    return Option.getOrNull(Schema.decodeUnknownOption(Views)(decodeURIComponent(found)));
  } catch {
    return null;
  }
};

/** What is wrong with the page, one line each. Empty: nothing that a machine can see. */
const problemsOf = (views: ReadonlyArray<View>) => {
  const problems = new Set<string>();

  for (const view of views) {
    if (view.stuck)
      problems.add(
        "The artifact did not answer: its code runs without end, or a tag such as <script> is not closed.",
      );

    for (const { text } of view.faults) problems.add(text);

    if (view.empty) problems.add("The artifact shows nothing.");

    if (view.needs > view.width + 4)
      problems.add(
        `At ${view.width} pixels wide the content is ${view.needs} pixels wide, so the artifact scrolls sideways${view.widest === "" ? "" : `. The widest element is ${view.widest}`}.`,
      );
  }

  return [...problems];
};

/** What the agent reads after it used a page. */
export const describeUse = (views: ReadonlyArray<View>, kept: boolean) => {
  const view = views.at(-1);

  if (view === undefined) return "The artifact did not answer.";

  const problems = problemsOf(views);

  const saved =
    view.changes.length === 0
      ? "The artifact saved no data."
      : `The artifact saved ${[...new Set(view.changes.map((change) => change.key))].join(", ")}${kept ? "." : " in a copy: nothing was kept."}`;

  return [
    view.failedStep === null
      ? "All steps are done."
      : `${view.failedStep}. The steps after it were not done.`,
    saved,
    ...(problems.length === 0
      ? []
      : [`Problems:\n${problems.map((one) => `- ${one}`).join("\n")}`]),
    ...scriptLine(view),
    ...shows(view),
  ].join("\n\n");
};

const scriptLine = ({ script }: View) =>
  script === null ? [] : [`Your script ${script.ok ? "returned" : "failed"}: ${script.text}`];

const shows = ({ text, controls }: View) => [
  ...(text === "" ? [] : [`The artifact shows:\n${text}`]),
  ...(controls.length === 0 ? [] : [`To click or fill in:\n${controls.join("\n")}`]),
];

/** What the agent reads after a page was opened. */
export const describe = (views: ReadonlyArray<View>, all: boolean) => {
  const problems = problemsOf(views);
  const wide = views.at(-1);

  return [
    problems.length === 0
      ? `Opened in a browser at ${WIDTHS.join(" and ")} pixels wide: no errors.`
      : `Opened in a browser at ${WIDTHS.join(" and ")} pixels wide. Problems:\n${problems.map((one) => `- ${one}`).join("\n")}`,
    ...(all && wide !== undefined ? shows(wide) : []),
  ].join("\n\n");
};
