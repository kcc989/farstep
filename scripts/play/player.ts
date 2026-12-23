/** Plays one scenario, or looks for faults around one page of the user docs. */
import * as Schema from "effect/Schema";
import type { Scenario } from "../../packages/server/src/lib/Acceptance.ts";
import { TOOLS, Window, type openBrowser } from "./browser.ts";
import { type Message, type Tool, ask } from "./model.ts";

const MAX_STEPS = 45;

/** Print each action, to follow a play at a desk. */
const watched = process.env["FARSTEP_PLAY_WATCH"] === "1";

/** The page after each of the last actions. Older ones are cut to their outcome: they are long. */
const PAGES_KEPT = 2;

const APP = `Farstep is a web app in which a person gives work to AI agents. A project has a chat, threads (agents at work), issues and context. You are signed in as the owner of a new, empty deployment that exists only for this test, so you may change and delete anything. Other testers use it at the same time: they make projects and chats too, so use your own, and leave alone what you did not make.

After each action you get the page as a tree. [ref=e12] names an element for the next action; the refs are new each time. Do one action at a time. A message to an agent can take a minute or two: use wait, and wait again while the page shows that the agent works. If one way does not work, try another as a person would: a menu, a tab, a button that shows only when you point at a row.`;

const PLAY = `You test an app as a careful person would. Play the scenario and say if the app does what it says.

${APP}

End with finish:
- passed: you did each step, and saw each result that the scenario asks for.
- failed: the app does something else. Be sure: look again, reload, or wait before you say it. Small differences in words are not failures, and neither is a slow answer that comes.
  A thing that the scenario names and that is not there, after you looked where a person would, is a failure too: say so and stop looking.
- blocked: you could not play it for a reason outside the app, or you do not find where to start.
Say only what you saw on the page.`;

const EXPLORE = `You look for faults in an app, as a skilled and curious tester would.

${APP}

You get one page of the user docs. Choose what it says about the web app that you can try without another service (no GitHub, no Linear, no sign-in elsewhere, no Mac app). Try it, then try what people do by accident: odd text (long, empty, accents, emoji, <b>tags</b>), two clicks, reload in the middle, Back, Escape, a phone-size window. Look at a picture of the window now and then.

A fault is: an error or a blank page, lost or wrong data, a button that does nothing, a control that cannot be reached, text that is cut off or on top of other text, or a thing that the docs promise and the app does not do. It is not a fault: a matter of taste, a missing feature that the docs do not promise, the words or mistakes of the AI model, or a thing you saw only once and could not repeat.

End with report. Give at most 3 faults, the worst first, and none if you found none: a report with no fault is a good report. Write each one so that a person who never saw it can do the same in a new project.`;

const text = { type: "string" };

const FINISH: Tool = {
  name: "finish",
  description: "End the play with its result.",
  properties: {
    result: { type: "string", enum: ["passed", "failed", "blocked"] },
    saw: {
      type: "string",
      description: "What you did and what the page showed, in 1 to 4 sentences.",
    },
  },
  required: ["result", "saw"],
};

const REPORT: Tool = {
  name: "report",
  description: "End the search with the faults you found.",
  properties: {
    tried: { type: "string", description: "What you tried, in 1 to 4 sentences." },
    faults: {
      type: "array",
      items: {
        type: "object",
        properties: {
          title: { ...text, description: "What is wrong, in at most 10 words." },
          scenario: {
            ...text,
            description:
              "The steps from a new project or chat, then what must be seen when the app is right. Do not say here what goes wrong.",
          },
          saw: { ...text, description: "What the app did instead." },
        },
        required: ["title", "scenario", "saw"],
      },
    },
  },
  required: ["tried", "faults"],
};

const Finish = Schema.Struct({
  result: Schema.Literals(["passed", "failed", "blocked"]),
  saw: Schema.String,
});

const Report = Schema.Struct({
  tried: Schema.String,
  faults: Schema.Array(
    Schema.Struct({ title: Schema.String, scenario: Schema.String, saw: Schema.String }),
  ),
});

export type Found = (typeof Report.Type)["faults"][number];

export interface Played {
  readonly result: (typeof Finish.Type)["result"];
  readonly saw: string;
  /** Errors that the browser saw, whatever the player says. */
  readonly errors: ReadonlyArray<string>;
  /** What was done, one line for each action. */
  readonly steps: ReadonlyArray<string>;
  /** The window at the end, as a JPEG. */
  readonly picture: Buffer | null;
}

interface Step {
  readonly said: string;
  readonly id: string;
  readonly name: string;
  readonly input: string;
  readonly outcome: string;
  readonly page: string;
  /** The element that a ref meant when it was used, such as `button "New issue"`. */
  readonly element: string;
}

const elementIn = (page: string, input: string) => {
  const ref = /"ref":\s*"([^"]+)"/.exec(input)?.[1] ?? "";

  const line =
    ref === "" ? "" : (page.split("\n").find((one) => one.includes(`[ref=${ref}]`)) ?? "");

  return line
    .replace(/^\s*- '?/, "")
    .replaceAll(/ \[[^\]]*\]/g, "")
    .replace(/'?:$/, "")
    .slice(0, 120);
};

const messagesOf = (
  system: string,
  task: string,
  first: string,
  steps: ReadonlyArray<Step>,
  picture: Buffer | null,
): ReadonlyArray<Message> => {
  const recent = steps.length - PAGES_KEPT;

  const past = steps.flatMap((step, index): ReadonlyArray<Message> => [
    {
      role: "assistant",
      content: step.said,
      tool_calls: [
        { id: step.id, type: "function", function: { name: step.name, arguments: step.input } },
      ],
    },
    {
      role: "tool",
      tool_call_id: step.id,
      content: index >= recent ? `${step.outcome}\n\n${step.page}` : step.outcome,
    },
  ]);

  const shown: ReadonlyArray<Message> =
    picture === null
      ? []
      : [
          {
            role: "user",
            content: [
              { type: "text", text: "The window now:" },
              {
                type: "image_url",
                image_url: { url: `data:image/jpeg;base64,${picture.toString("base64")}` },
              },
            ],
          },
        ];

  return [
    { role: "system", content: system },
    { role: "user", content: steps.length === 0 ? `${task}\n\nThe page now:\n${first}` : task },
    ...past,
    ...shown,
  ];
};

/** Act until the player calls `end`. The input of that call is given to `decode`. */
const perform = async <T>(
  window: Window,
  system: string,
  task: string,
  end: Tool,
  decode: (json: string) => T,
): Promise<{ readonly answer: T | null; readonly steps: ReadonlyArray<string> }> => {
  const steps: Array<Step> = [];
  const first = await window.read();
  let picture: Buffer | null = null;

  for (let count = 0; count < MAX_STEPS + 3; count += 1) {
    const last = count >= MAX_STEPS;

    const { text: said, call } = await ask(
      messagesOf(
        system,
        last
          ? `${task}\n\nNo more actions: call ${end.name} now, with what you saw so far.`
          : `${task}\n\n(${MAX_STEPS - count} actions left.)`,
        first,
        steps,
        picture,
      ),
      last ? [end] : [...TOOLS, end],
      last,
    );

    picture = null;

    // It wrote words and called nothing. Say so in the shape of an action, so the talk goes on.
    if (call === null) {
      steps.push({
        said,
        id: `none-${count}`,
        name: "wait",
        input: '{"seconds":0}',
        outcome: `You called no tool. Act, or end with ${end.name}.`,
        page: await window.read(),
        element: "",
      });

      continue;
    }

    if (call.name === end.name)
      try {
        return { answer: decode(call.input), steps: lines(steps) };
      } catch (error) {
        steps.push({
          ...call,
          said,
          outcome: `Not accepted: ${String(error)}`,
          page: "",
          element: "",
        });

        continue;
      }

    const element = elementIn(steps.at(-1)?.page ?? first, call.input);
    const outcome = await window.act(call.name, call.input);

    if (window.isClosed()) throw new Error("The browser was closed.");

    if (call.name === "look") picture = await window.picture().catch(() => null);

    steps.push({ ...call, said, outcome, page: await window.read(), element });

    if (watched) console.log(`      ${lines(steps.slice(-1)).join("")}  // ${said.slice(0, 200)}`);
  }

  return { answer: null, steps: lines(steps) };
};

const lines = (steps: ReadonlyArray<Step>) =>
  steps.map(({ name, input, outcome, element }) =>
    `${name} ${input}${element === "" ? "" : ` (${element})`}${outcome === "Done." ? "" : ` -> ${outcome}`}`.slice(
      0,
      400,
    ),
  );

export const play = async (
  browser: Awaited<ReturnType<typeof openBrowser>>,
  scenario: Pick<Scenario, "title" | "text">,
): Promise<Played> => {
  const window = await Window.open(browser);

  try {
    const { answer, steps } = await perform(
      window,
      PLAY,
      `# ${scenario.title}\n\n${scenario.text}`,
      FINISH,
      (json) => Schema.decodeUnknownSync(Finish)(JSON.parse(json)),
    );

    return {
      result: answer?.result ?? "blocked",
      saw: answer?.saw ?? "The player did not come to an end.",
      errors: window.errors,
      steps,
      picture: await window.picture().catch(() => null),
    };
  } finally {
    await window.close();
  }
};

export const explore = async (
  browser: Awaited<ReturnType<typeof openBrowser>>,
  docs: string,
  known: ReadonlyArray<string>,
) => {
  const window = await Window.open(browser);

  try {
    const { answer, steps } = await perform(
      window,
      EXPLORE,
      `${docs}\n\n# Already known, do not report again\n${known.map((title) => `- ${title}`).join("\n") || "Nothing."}`,
      REPORT,
      (json) => Schema.decodeUnknownSync(Report)(JSON.parse(json)),
    );

    return {
      tried: answer?.tried ?? "The player did not come to an end.",
      faults: (answer?.faults ?? []).slice(0, 3),
      errors: window.errors,
      steps,
    };
  } finally {
    await window.close();
  }
};
