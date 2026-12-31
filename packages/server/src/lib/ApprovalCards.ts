import type { AskCard, AskChoice, AskFact } from "@farstep/contract/Ask";
import { eventLabel } from "@farstep/contract/Automation";
import { ALWAYS_ASKED_LABELS, WORKFLOW_PUSH } from "@farstep/contract/Controls";
import { type Environment, SIZE_LABEL, type WorkspaceSize } from "@farstep/contract/Environment";
import { GRANT_TOOL } from "@farstep/contract/Merge";
import {
  failedProof,
  isRunning,
  isVerifier,
  openFindings,
  type Review,
  type ReviewAgent,
  reviewLabel,
} from "@farstep/contract/ReviewAgent";
import type { ProjectRef } from "@farstep/contract/Project";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { CiState } from "./GitHubCi.ts";
import { FOLDER_SERVER } from "./FolderMcp.ts";
import { type Look, placeOf } from "./Extensions.ts";
import { CANCELED } from "./MergeQueue.ts";
import { ownerOf } from "./HostOwner.ts";
import type { ScreenSpec } from "./Screens.ts";

/**
 * The words on the card that asks the person about one call: what the agent wants, what to know
 * first, and what each answer leads to. A card never hides a part of the input. What it does not
 * say makes `covered` false, and the apps then show the exact input too.
 */

const FACT_LIMIT = 300;

const FACTS_LIMIT = 8;

/** How much of a longer value its fact shows. The exact input has all of it. */
const START_LIMIT = 120;

/** The name of the agent's own words about a call. */
export const AGENT_SAYS = "The agent says";

const TITLE_LIMIT = 200;

const fact = (label: string | null, text: string, tone: AskFact["tone"] = "plain"): AskFact => ({
  label,
  text,
  tone,
});

const choice = (label: string, says = ""): AskChoice => ({ label, says });

/** `create_issue` and `createIssue` as "create issue". */
const wordsOf = (name: string) =>
  name
    .replaceAll(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replaceAll(/[_-]+/g, " ")
    .trim()
    .toLowerCase();

const titled = (text: string) => `${text.slice(0, 1).toUpperCase()}${text.slice(1)}`;

const short = (text: string) =>
  text.length <= TITLE_LIMIT ? text : `${text.slice(0, TITLE_LIMIT)}…`;

/** The first line of a long value: more of it is not easier to understand. */
const startOf = (text: string) =>
  `${(text.trim().split("\n", 1)[0] ?? "").slice(0, START_LIMIT).trimEnd()} …`;

const JsonObject = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Json));

const objectOf = (input: string) =>
  Option.getOrElse(Schema.decodeUnknownOption(JsonObject)(input), () => null);

type Fields = NonNullable<ReturnType<typeof objectOf>>;

const isText = (value: unknown): value is string => Schema.is(Schema.String)(value);

const isPlain = Schema.is(Schema.Union([Schema.String, Schema.Number, Schema.Boolean]));

const isPlainList = Schema.is(
  Schema.Array(Schema.Union([Schema.String, Schema.Number, Schema.Boolean])),
);

/** The fields of an input as facts, and whether that is all of it. */
const factsOf = (fields: Fields) => {
  let covered = true;

  const facts = Object.entries(fields).flatMap(([key, value]) => {
    const text = isPlain(value) ? String(value) : isPlainList(value) ? value.join(", ") : null;

    if (text === null) {
      covered = false;

      return [];
    }

    if (text.length > FACT_LIMIT) covered = false;

    return [
      fact(
        titled(wordsOf(key)),
        text === "" ? "(empty)" : text.length > FACT_LIMIT ? startOf(text) : text,
      ),
    ];
  });

  return { facts: facts.slice(0, FACTS_LIMIT), covered: covered && facts.length <= FACTS_LIMIT };
};

/** A yes that is good for more than this call. `stopped`: auto mode stopped the call. */
const forChat = (stopped: boolean, like: string, all: string): AskChoice =>
  stopped
    ? choice(
        `Allow ${like} like this`,
        "This one runs now, and others like it in this chat run without a question.",
      )
    : choice(`Allow ${all} in this chat`, "They run without a question from now on.");

/** The field of a built-in tool that says what it is about, and the question with it. */
const BUILTIN = new Map<
  string,
  {
    readonly field: string;
    readonly question: (value: string) => string;
    readonly yes: string;
    readonly like: string;
    readonly all: string;
  }
>([
  [
    "read",
    {
      field: "file_path",
      question: (path) => `Read ${path}?`,
      yes: "Read it",
      like: "reads",
      all: "all file reads",
    },
  ],
  [
    "edit",
    {
      field: "file_path",
      question: (path) => `Change ${path}?`,
      yes: "Change it",
      like: "changes",
      all: "all file changes",
    },
  ],
  [
    "web_search",
    {
      field: "query",
      question: (query) => `Search the web for “${query}”?`,
      yes: "Search",
      like: "searches",
      all: "all web searches",
    },
  ],
  [
    "web_fetch",
    {
      field: "url",
      question: (url) => `Read the page ${url}?`,
      yes: "Read it",
      like: "pages",
      all: "all web pages",
    },
  ],
]);

const CODE: ReadonlyMap<string, { readonly field: string; readonly what: string }> = new Map([
  ["bash", { field: "command", what: "command" }],
  [`mcp__${FOLDER_SERVER}__bash`, { field: "command", what: "command" }],
  ["code_mode", { field: "code", what: "program" }],
]);

const without = (fields: Fields, ...keys: ReadonlyArray<string>): Fields =>
  Object.fromEntries(Object.entries(fields).filter(([key]) => !keys.includes(key)));

interface Asked {
  readonly tool: string;
  /** The whole input. */
  readonly input: string;
  /** Auto mode stopped the call. */
  readonly stopped: boolean;
  /** The page of an MCP App makes the call. */
  readonly page: boolean;
}

/** A command or a program: it shows word for word, and what else the call sets shows as facts. */
const codeCard = ({ input, stopped, tool }: Asked): AskCard | null => {
  const kind = CODE.get(tool);
  const fields = objectOf(input);
  const code = kind === undefined ? null : fields?.[kind.field];

  if (kind === undefined || fields === null || !isText(code)) return null;

  const { description } = fields;

  const rest = factsOf(
    without(fields, kind.field, ...(isText(description) ? ["description"] : [])),
  );

  const said = isText(description) && description.trim() !== "" ? [description] : [];
  const cut = said.some((text) => text.length > FACT_LIMIT);

  return {
    question: `Run this ${kind.what}?`,
    link: null,
    facts: [...said.map((text) => fact(AGENT_SAYS, text.slice(0, FACT_LIMIT))), ...rest.facts],
    code,
    covered: rest.covered && !cut,
    once: choice("Run it", `Only this ${kind.what}, once.`),
    always: forChat(stopped, `${kind.what}s`, `all ${kind.what}s`),
    deny: choice("Don't run it", "The agent goes on another way, or asks you."),
  };
};

const builtinCard = ({ input, stopped, tool }: Asked): AskCard | null => {
  const kind = BUILTIN.get(tool);
  const fields = objectOf(input);

  if (kind === undefined || fields === null) return null;

  // Agents name the path of a file in two ways.
  const field = kind.field === "file_path" && !("file_path" in fields) ? "path" : kind.field;
  const value = fields[field];

  if (!isText(value) || value.length > TITLE_LIMIT) return null;

  return {
    question: kind.question(value),
    link: null,
    ...factsOf(without(fields, field)),
    code: null,
    once: choice(kind.yes, "Only this time."),
    always: forChat(stopped, kind.like, kind.all),
    deny: choice("Don't allow it", "The agent goes on another way, or asks you."),
  };
};

/**
 * A page whose address nobody named. The address shows whole, because it can carry data to the
 * site. `site`: what one yes can open for the rest of the chat.
 */
export const pageCard = (url: string, site: string): AskCard => ({
  question: `Read a page on ${site}?`,
  link: null,
  facts: [fact(null, ownerOf(new URL(url).hostname))],
  code: url,
  covered: true,
  once: choice("Read it", "Only this page."),
  always: choice(
    `Allow all pages on ${site}`,
    "Agents in this chat read them without a question from now on.",
  ),
  deny: choice("Don't read it", "The agent goes on without the page."),
});

/** The tool of a connector, or any other tool, with the values that it gets. */
const toolCard = ({ input, page, stopped, tool }: Asked): AskCard => {
  const [, server = null, name = tool] = /^mcp__(.+?)__(.+)$/.exec(tool) ?? [];
  const fields = objectOf(input);
  const { covered, facts } = fields === null ? { covered: false, facts: [] } : factsOf(fields);
  const where = server === null || server === "project" ? "" : ` in ${server}`;
  const action = `“${wordsOf(name)}”`;

  return {
    question: page
      ? `Let the page of ${server ?? "this app"} run ${action}?`
      : `Let the agent run ${action}${where}?`,
    link: null,
    facts,
    code: null,
    covered,
    once: choice("Allow it", "Once, with exactly these values."),
    always: stopped
      ? forChat(true, "calls", "calls")
      : choice(`Always allow ${action} in this chat`, "With any values, without a question."),
    deny: choice(
      "Don't allow it",
      page
        ? "The page can't do this. The agent goes on."
        : "The agent goes on another way, or asks you.",
    ),
  };
};

const Variables = Schema.Record(Schema.String, Schema.String);

/** What an agent wants to change in an environment. */
export interface SettingsChange {
  readonly setupScript?: string | undefined;
  readonly network?: Environment["network"] | undefined;
  readonly packageManagers?: boolean | undefined;
  readonly addHosts?: ReadonlyArray<string> | undefined;
  readonly removeHosts?: ReadonlyArray<string> | undefined;
  readonly webPages?: boolean | undefined;
  readonly setVariables?: typeof Variables.Type | undefined;
  readonly removeVariables?: ReadonlyArray<string> | undefined;
  readonly workspaceSize?: WorkspaceSize | undefined;
}

const NETWORK = {
  none: { question: "Block all network access for agents?", says: "Agents reach no address" },
  limited: {
    question: "Limit agents to the allowed addresses?",
    says: "Agents reach only the allowed addresses",
  },
  full: {
    question: "Let agents reach the whole internet?",
    says: "Agents can read from any address and send data to it",
  },
} as const satisfies Record<Environment["network"], { question: string; says: string }>;

interface Part {
  /** The question when nothing else changes. */
  readonly question: string;
  readonly facts: ReadonlyArray<AskFact>;
}

const scriptPart = (before: string, after: string): Part => {
  const had = before.trim() !== "";

  if (after.trim() === "")
    return {
      question: "Remove the setup script of new workspaces?",
      facts: [fact("Setup script", "New workspaces start without it.")],
    };

  return {
    question: had
      ? "Change what runs when a workspace starts?"
      : "Run a setup script when a workspace starts?",
    facts: [
      fact(
        "Setup script",
        `Runs in each new workspace, before the agent works.${had ? " Replaces the script that is there now." : ""}`,
      ),
    ],
  };
};

const hostsPart = (added: ReadonlyArray<string>, removed: ReadonlyArray<string>): Part => {
  const [first = ""] = [...added, ...removed];
  const one = added.length + removed.length === 1;

  return {
    question: !one
      ? "Change which addresses agents can reach?"
      : added.length === 1
        ? `Let agents reach ${first}?`
        : `Take ${first} off the allowed addresses?`,
    facts: [
      ...added.map((host) => fact(`Allow ${host}`, ownerOf(host))),
      ...removed.map((host) => fact("No longer allow", host)),
    ],
  };
};

const variablesPart = (variables: ReadonlyArray<readonly [string, string]>): Part => ({
  question:
    variables.length === 1
      ? `Set the variable ${variables[0]?.[0] ?? ""} for agents?`
      : `Set ${variables.length} variables for agents?`,
  facts: variables.map(([name, value]) => fact(name, value === "" ? "(empty)" : value)),
});

/**
 * The card for a change of the environment: what gets different, and why. The script shows word for
 * word, and each other value is a fact, so the card says all that the input holds.
 */
export const settingsCard = (
  environment: Pick<Environment, "name" | "setupScript">,
  change: SettingsChange,
  reason: string,
): AskCard => {
  const { addHosts = [], network, packageManagers, removeHosts = [], setupScript } = change;
  const { removeVariables = [] } = change;
  const variables = Object.entries(change.setVariables ?? {});

  const parts: ReadonlyArray<Part> = [
    ...(setupScript === undefined ? [] : [scriptPart(environment.setupScript, setupScript)]),
    ...(network === undefined
      ? []
      : [
          {
            question: NETWORK[network].question,
            facts: [fact("Network access", `${NETWORK[network].says}.`)],
          },
        ]),
    ...(packageManagers === undefined
      ? []
      : [
          {
            question: packageManagers
              ? "Let agents download from the package registries?"
              : "Stop downloads from the package registries?",
            facts: [fact("Package registries", packageManagers ? "Allowed" : "Not allowed")],
          },
        ]),
    ...(addHosts.length + removeHosts.length === 0 ? [] : [hostsPart(addHosts, removeHosts)]),
    ...(change.webPages === undefined
      ? []
      : [
          {
            question: change.webPages
              ? "Let agents read web pages of other sites?"
              : "Stop agents from reading web pages of other sites?",
            facts: [fact("Web pages of other sites", change.webPages ? "Can be read" : "Blocked")],
          },
        ]),
    ...(variables.length === 0 ? [] : [variablesPart(variables)]),
    ...(removeVariables.length === 0
      ? []
      : [
          {
            question:
              removeVariables.length === 1
                ? `Remove the variable ${removeVariables[0] ?? ""}?`
                : `Remove ${removeVariables.length} variables?`,
            facts: [fact("No longer set", removeVariables.join(", "))],
          },
        ]),
    ...(change.workspaceSize === undefined
      ? []
      : [
          {
            question: "Change the size of the workspaces?",
            facts: [
              fact(
                "Workspace size",
                `${SIZE_LABEL[change.workspaceSize]}. A larger one costs more.`,
              ),
            ],
          },
        ]),
  ];

  const [only] = parts;
  const kept = setupScript !== undefined || variables.length + removeVariables.length > 0;

  return {
    question:
      parts.length === 1 && only !== undefined
        ? only.question
        : "Change how the workspaces of agents are set up?",
    link: null,
    facts: [fact(AGENT_SAYS, reason), ...parts.flatMap(({ facts }) => facts)],
    code: setupScript === undefined || setupScript.trim() === "" ? null : setupScript,
    covered: true,
    once: choice(
      "Save the change",
      `Each project with the environment “${short(environment.name)}” gets it.${kept ? " A workspace that runs keeps its script and variables." : ""}`,
    ),
    always: null,
    deny: choice("Leave it as it is", "The agent goes on without this change."),
  };
};

/** The card for the project's use of the Cloudflare account, or for its end. */
export const deploysCard = (on: boolean, account: string | null, reason: string): AskCard => ({
  question: on
    ? `Let this project deploy to “${short(account ?? "Cloudflare")}”?`
    : "Turn off deploys for this project?",
  link: null,
  facts: [fact(AGENT_SAYS, reason)],
  code: null,
  covered: true,
  once: on
    ? choice(
        "Turn on deploys",
        "Each open change gets a preview at its own address, and each merge goes live. Cloudflare can bill the account for it.",
      )
    : choice("Turn off deploys", "Previews go away. What is live stays live."),
  always: null,
  deny: choice("Leave it as it is", "The agent goes on without this change."),
});

/** What a push with changed workflow files is about: its input, word for word. */
export const WorkflowPush = Schema.Struct({
  repository: Schema.String,
  branch: Schema.String,
  commit: Schema.String,
  /** The first changed file, as GitHub names it. */
  file: Schema.String,
});

export type WorkflowPush = typeof WorkflowPush.Type;

/** Whether the input of a question is about workflow files of this repository. */
export const isPushTo = (repository: string, input: string) =>
  Option.exists(
    Schema.decodeUnknownOption(Schema.fromJsonString(WorkflowPush))(input),
    (push) => push.repository === repository,
  );

/** The card for changed workflow files, with why auto mode did not let them pass. */
export const workflowPushCard = (push: WorkflowPush, reason: string): AskCard => {
  const card = workflowCard({ ...push });

  return { ...card, facts: [fact("Why you are asked", reason), ...card.facts] };
};

/** A failed deploy of the default branch. `step`: where it failed; null: before any step. */
export interface FailedDeploy {
  readonly repository: string;
  readonly commit: string;
  readonly step: string | null;
}

/** The card for running a failed deploy again. */
export const deployCard = (
  { commit, repository, step }: FailedDeploy,
  reason: string,
): AskCard => ({
  question: `Run the failed deploy of ${short(repository)} again?`,
  link: null,
  facts: [
    fact(AGENT_SAYS, reason),
    ...(commit === "" ? [] : [fact("Commit", commit.slice(0, 7))]),
    ...(step === null ? [] : [fact("Failed at", step)]),
  ],
  code: null,
  covered: true,
  once: choice("Run it again", "The same commit deploys to production. When it works, it is live."),
  always: null,
  deny: choice("Don't run it", "Production stays as it is."),
});

const workflowCard = (fields: Fields): AskCard => ({
  question: "Push changed GitHub workflow files?",
  link: null,
  ...factsOf(fields),
  code: null,
  once: choice(
    "Push this commit",
    "GitHub can run the changed workflow at once, with the repository's secrets.",
  ),
  always: null,
  deny: choice("Don't push it", "The change to these files stays out of GitHub."),
});

/** Hosts that an agent asks for. The environment is null while the project has none. */
export interface HostsRequest {
  readonly hosts: ReadonlyArray<string>;
  readonly environment: string | null;
}

/** The card for blocked hosts: why, whose they are, and what a yes opens. */
export const hostsCard = ({ environment, hosts }: HostsRequest, reason: string): AskCard => {
  const [first = ""] = hosts;
  const it = hosts.length === 1 ? "it" : "them";

  return {
    question:
      hosts.length === 1
        ? `Let agents reach ${first}?`
        : `Let agents reach ${hosts.length} addresses?`,
    link: null,
    facts: [fact(AGENT_SAYS, reason), ...hosts.map((host) => fact(host, ownerOf(host)))],
    code: null,
    covered: true,
    once: choice(
      `Allow ${it}`,
      `From now on, agents can read from ${it} and send data to ${it}, in ${
        environment === null ? "this project" : `each project with the environment “${environment}”`
      }.`,
    ),
    always: null,
    deny: choice(`Keep ${it} blocked`, `The agent goes on without ${it}.`),
  };
};

/** An extension that an agent wants to install, and where its agents' commands can go. */
export interface ExtensionRequest extends Look {
  readonly environment: Pick<Environment, "network" | "allowedHosts" | "packageManagers">;
}

const NAME_LIMIT = 60;

/** Text that a stranger wrote, on one line and with nothing in it that does not show. */
const shown = (text: string) => text.replaceAll(/\s+/g, " ").replaceAll(/\p{C}/gu, "").trim();

/** A name that a stranger wrote: not the length of a sentence. */
const named = (text: string) => shown(text).slice(0, NAME_LIMIT);

const hostsOf = ({ allowedHosts, network, packageManagers }: ExtensionRequest["environment"]) =>
  network === "limited"
    ? `Commands of its agents reach only what this project allows: ${
        [...allowedHosts, ...(packageManagers ? ["package registries"] : [])].join(", ") ||
        "nothing"
      }. Its code has no network.`
    : `${NETWORK[network].says}, also with the commands of its agents. Its code has no network.`;

const runsCommands = (agent: ReviewAgent) => agent.shell === true || isVerifier(agent);

/** "A deploy fails" in the middle of a sentence. */
const happens = (event: string) => {
  const label = eventLabel(event);

  return `${label.slice(0, 1).toLowerCase()}${label.slice(1)}`;
};

const agentFact = (agent: ReviewAgent) =>
  fact(
    named(agent.name),
    [
      `An agent that looks at each change${agent.paths.length === 0 ? "" : ` with files such as ${shown(agent.paths.join(", "))}`}.`,
      runsCommands(agent) ? "It runs commands in a workspace." : "It only reads.",
    ].join(" "),
  );

const dotted = (types: ReadonlyArray<string>) => types.map((type) => `.${type}`).join(", ");

/** "glb" for a pattern that names all files of that type. */
const typeOf = (item: string) => /^(?:\*\*\/)?\*\.([A-Za-z0-9]+)$/.exec(item)?.[1];

/** The files of these patterns in words. */
const filesInWords = (patterns: ReadonlyArray<string>) => {
  // One of only wildcards, such as `*.*`, leaves out so little that its text would only mislead.
  if (patterns.some((item) => /^[*?./]+$/.test(item)))
    return "all files of the project, except hidden files and files sent in chats";

  const types = patterns.flatMap((item) => typeOf(item) ?? []);
  const others = patterns.filter((item) => typeOf(item) === undefined);

  return [
    ...others.map((item) => {
      const folder = /^([^*?]+)\/\*\*(?:\/\*)?$/.exec(item)?.[1];

      return folder === undefined ? item : `all in the folder ${folder}`;
    }),
    ...(types.length === 0 ? [] : [`all ${dotted([...new Set(types)])} files`]),
  ].join(", ");
};

/** What the screens of an update get that those of the installed version do not have. */
const newForScreens = (screens: ReadonlyArray<ScreenSpec>, before: ReadonlyArray<ScreenSpec>) => {
  const lines = screens.flatMap((screen) => {
    const old = before.find(({ id }) => id === screen.id);

    if (old === undefined) return [`The screen “${named(screen.name)}” is new.`];

    const added = (key: "files" | "opens" | "packages") =>
      screen[key].filter((item) => !old[key].includes(item));

    const [files, opens, packages] = [added("files"), added("opens"), added("packages")];

    const gets = [
      ...(files.length === 0 ? [] : [`read ${filesInWords(files)}`]),
      ...(opens.length === 0 ? [] : [`show ${dotted(opens)} files that you open`]),
      ...(packages.length === 0 ? [] : [`load ${packages.join(", ")} from npm`]),
    ];

    return gets.length === 0
      ? []
      : [`The screen “${named(screen.name)}” can now also ${gets.join(", and ")}.`];
  });

  return lines.length === 0
    ? "Its screens can read and load no more than now. Their code can be different."
    : lines.join(" ");
};

/** Where a screen shows, which files it reads and whose code it loads. */
const screenFact = ({ files, name, opens, packages, tab }: ScreenSpec) =>
  fact(
    `Screen: ${named(name)}`,
    [
      tab === undefined ? null : `It adds the tab “${tab.name}” to the side panel.`,
      opens.length === 0 ? null : `It shows files that you open of the types ${dotted(opens)}.`,
      files.length === 0
        ? "It can read no other files of the project."
        : `It can read these files of the project at any time: ${filesInWords(files)}.`,
      packages.length === 0 ? null : `It loads public code from npm: ${packages.join(", ")}.`,
      "It cannot change files, use tools or send messages.",
    ]
      .filter((line) => line !== null)
      .join(" "),
  );

const RUNS =
  "It works for all repositories of this project. It can stop a merge, write issues and give work to agents, which adds to your usage.";

/** What an extension brings: its agents, events and screens, their tools and the hosts that they reach. */
export const extensionCard = (
  { actions, agents, before, environment, extension, screens, screensBefore }: ExtensionRequest,
  reason: string,
): AskCard => {
  const { commit, source } = extension;
  const { folder, slug } = placeOf(source);
  const at = `https://github.com/${slug}`;
  const runs = agents.length + actions.length > 0;

  return {
    question:
      before === null ? `Install the extension “${source}”?` : `Update the extension “${source}”?`,
    link:
      before === null
        ? { label: "Read its files", url: `${at}/tree/${commit}/${folder}.farstep` }
        : { label: "See what changed", url: `${at}/compare/${before}...${commit}` },
    facts: [
      fact(AGENT_SAYS, reason),
      ...agents.map(agentFact),
      ...actions.map(({ name, on, outside }) =>
        fact(
          named(name),
          `Code that runs when ${on.map(happens).join(", or ")}${outside ? ". Also for people outside the team" : ""}.`,
        ),
      ),
      ...(before === null || screens.length === 0
        ? []
        : [fact("New for its screens", newForScreens(screens, screensBefore))]),
      ...screens.map(screenFact),
      ...(runs
        ? [
            fact(
              "Network",
              agents.some(runsCommands)
                ? hostsOf(environment)
                : "None: its agents run no commands, and its code has no network.",
            ),
          ]
        : []),
      fact("Version", `Commit ${commit.slice(0, 7)}. A newer one needs your yes again.`),
    ],
    code: null,
    covered: true,
    once: choice(
      before === null ? "Install it" : "Update it",
      [
        ...(runs ? [RUNS] : []),
        ...(screens.length === 0
          ? []
          : [
              "Its screens show for everyone in this project. Install it only if you trust its author with the files that they read.",
            ]),
      ].join(" "),
    ),
    always: null,
    deny: choice(
      before === null ? "Don't install it" : "Keep the version from before",
      "The agent goes on without this change.",
    ),
  };
};

export const extensionRemovalCard = (source: string, reason: string): AskCard => ({
  question: `Remove the extension “${source}”?`,
  link: null,
  facts: [fact(AGENT_SAYS, reason)],
  code: null,
  covered: true,
  once: choice(
    "Remove it",
    "Its agents and its code stop, its checks hold no change any more, and its screens go.",
  ),
  always: null,
  deny: choice("Keep it", "The agent goes on without this change."),
});

/** The question before the first message to another project, with the whole message. */
export const messageCard = (project: ProjectRef, text: string): AskCard => ({
  question: `Allow messages between this project and ${project.name}?`,
  link: null,
  project,
  facts: [
    fact("Message", text),
    fact(null, "What the agents share stays in both projects, even if you delete one."),
  ],
  code: null,
  covered: true,
  once: choice("Allow once", "This message goes, and one answer to it can come back."),
  always: choice("Always allow", "The two projects can message each other from now on."),
  deny: choice("Deny", "Nothing is sent."),
});

/** The apps add until when, in the person's own time. */
const grantCard: AskCard = {
  question: "Merge finished changes without asking you?",
  link: null,
  facts: [],
  code: null,
  covered: true,
  once: choice("Allow it until then", "You can end it at any time."),
  always: null,
  deny: choice("Keep asking me", "Each merge waits for your yes."),
};

/** The card for a call, from its input alone. */
export const cardOf = (asked: Asked): AskCard => {
  const { input, tool } = asked;
  const fields = objectOf(input);

  if (tool === `mcp__project__${GRANT_TOOL}`) return grantCard;

  if (tool === WORKFLOW_PUSH && fields !== null) return workflowCard(fields);

  const card = codeCard(asked) ?? builtinCard(asked) ?? toolCard(asked);
  const label = ALWAYS_ASKED_LABELS.get(tool);

  return label === undefined ? card : { ...card, question: `${label}?`, always: null };
};

export interface Merge {
  readonly title: string;
  /** Its page on the Git host; null for a change stored in Farstep. */
  readonly link: AskCard["link"];
  /** The thread that made it; null when it is the one that asks, or no thread made it. */
  readonly thread: { readonly id: string; readonly title: string } | null;
  /** The branch that it goes into. */
  readonly base: string;
  readonly commit: string;
  readonly checks: CiState;
  /** The checks that did not end wait for an approval on the Git host. */
  readonly waits?: boolean;
  readonly reviews: ReadonlyArray<Review>;
  /** A review agent is on. With none, a missing review is nothing to tell. */
  readonly reviewable: boolean;
  /** The merge queue does it, which waits for checks. */
  readonly queued: boolean;
  /** What is substantially different since the owner said yes to it before. */
  readonly changed: string | null;
}

const CHECKS: Readonly<Record<CiState, AskFact>> = {
  success: fact(null, "Checks passed", "good"),
  pending: fact(null, "Checks still run"),
  failure: fact(null, "Checks failed", "bad"),
  none: fact(null, "This change has no checks"),
};

/** What one review says about exactly this commit. */
const reviewFact = (review: Review, commit: string, now: number): AskFact => {
  const { agentName } = review;

  if (review.failing === true && review.head === commit)
    return fact(null, `${agentName}: ${reviewLabel(review, now)}`, "bad");

  if (isRunning(review, now)) return fact(null, `${agentName} still runs`);

  if (review.state === "running" || review.state === "failed")
    return fact(null, `${agentName} did not finish, so it says nothing about this change`, "bad");

  if (review.state === "skipped") return fact(null, `${agentName}: ${reviewLabel(review, now)}`);

  if (review.head !== commit) return fact(null, `${agentName} read an earlier version`);

  const open = openFindings(review).length;

  if (open > 0)
    return fact(null, `${agentName}: ${open} open ${open === 1 ? "finding" : "findings"}`);

  const passed =
    failedProof(review).length === 0 &&
    (review.proof ?? []).every((item) => item.result === "passed");

  return passed
    ? fact(
        null,
        review.noApp === undefined
          ? `${agentName} passed`
          : `${agentName}: ${reviewLabel(review, now)}`,
        "good",
      )
    : fact(null, `${agentName}: ${reviewLabel(review, now)}`);
};

const quoted = (title: string) => `“${short(title)}”`;

/** What a review or a check says against a change, before what speaks for it. */
const RANK = { bad: 0, plain: 1, good: 2 } as const;

/** Why a yes from before does not count any more. The inbox and the project chat say the same. */
const canceledFact = (reason: string) => fact(null, `${CANCELED} ${reason}`, "bad");

/** The checks and the reviews of one change. */
const resultsOf = ({ checks, commit, reviewable, reviews, waits }: Merge, now: number) => [
  checks === "pending" && waits === true
    ? fact(null, "A deploy waits for an approval on GitHub")
    : CHECKS[checks],
  ...(reviews.length === 0 && reviewable
    ? [fact(null, "No review ran")]
    : reviews.slice(0, FACTS_LIMIT).map((review) => reviewFact(review, commit, now))),
];

/** The card for one yes to several changes, which merge in this order. */
export const mergesCard = (
  merges: ReadonlyArray<Merge & { readonly ref: string }>,
  now: number,
) => {
  const names = merges.map(({ title }) => quoted(title));
  const bases = [...new Set(merges.map(({ base }) => base))];

  const facts = merges.map((merge, index) => {
    const results = resultsOf(merge, now).toSorted((a, b) => RANK[a.tone] - RANK[b.tone]);
    const canceled = merge.changed === null ? [] : [`${CANCELED} ${merge.changed}`];

    return fact(
      null,
      `${index + 1}. ${quoted(merge.title)} (${merge.ref}). ${[...canceled, ...results.map(({ text }) => text)].join(". ")}`,
      canceled.length > 0 ? "bad" : (results[0]?.tone ?? "plain"),
    );
  });

  const card: AskCard = {
    question: `Merge these ${merges.length} changes${bases.length === 1 ? ` into ${bases[0]}` : ""}, in this order?`,
    link: null,
    threads: merges.flatMap(({ thread }) =>
      thread === null ? [] : [{ id: thread.id, title: short(thread.title) }],
    ),
    facts,
    code: null,
    covered: true,
    once: {
      ...choice(
        `Merge all ${merges.length}`,
        "Each one merges when its checks pass and the one before it is in. If one cannot merge, those after it wait.",
      ),
      said: `Merge ${names.join(", then ")}`,
      ...(facts.every(({ tone }) => tone === "good") ? { recommended: true } : undefined),
    },
    always: null,
    deny: {
      ...choice("Don't merge them", "The changes stay open."),
      said: `Don't merge ${names.join(", ")}`,
    },
  };

  return card;
};

/** The card for a merge, with what the checks and reviews say now. */
export const mergeCard = (merge: Merge, now: number): AskCard => {
  const { base, checks, commit, queued } = merge;
  const reviews = merge.reviews.map((review) => reviewFact(review, commit, now));

  const waits = queued && checks === "pending";

  // Farstep recommends a merge only when something looked at exactly this commit and found nothing.
  const recommended =
    checks === "success" && reviews.length > 0 && reviews.every(({ tone }) => tone === "good");

  const once = waits
    ? choice(
        "Merge it when the checks pass",
        `It goes into ${base} by itself, or the agent hears what failed.`,
      )
    : choice(
        "Merge it",
        queued && checks !== "none"
          ? `The checks run once more with the newest ${base}, then it goes in.`
          : `Commit ${commit.slice(0, 7)} goes into ${base} now.`,
      );

  return {
    question: `Merge “${short(merge.title)}” into ${base}?`,
    link: merge.link,
    ...(merge.thread === null
      ? undefined
      : { thread: { id: merge.thread.id, title: short(merge.thread.title) } }),
    facts: [
      ...(merge.changed === null ? [] : [canceledFact(merge.changed)]),
      ...resultsOf(merge, now),
    ],
    code: null,
    covered: true,
    once: {
      ...once,
      said: `Merge ${quoted(merge.title)} into ${base}`,
      ...(recommended ? { recommended } : undefined),
    },
    always: null,
    deny: {
      ...choice("Don't merge it", "The change stays open."),
      said: `Don't merge ${quoted(merge.title)}`,
    },
  };
};
