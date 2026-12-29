import type { Credential, ModelChoice, Provider } from "@farstep/contract/Credential";
import type { ThreadState } from "@farstep/contract/Thread";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { icon } from "./Icons.ts";

/** Sentence-case labels for the six thread states. */
export const stateLabel: Record<ThreadState, string> = {
  WaitingOnYou: "Waiting on you",
  ReadyForReview: "Ready for review",
  Working: "Working",
  Landing: "Landing",
  Idle: "Idle",
  Resolved: "Resolved",
};

/** An answer that nobody has read yet. Gray: it asks for nothing. */
export const unreadDot = <Msg>(h: Html.H<Msg>) =>
  h.span
    .class("unread-dot")
    .attr("role", "img")
    .attr("aria-label", "Unread")
    .attr("title", "Unread");

/** Short provider names, as in "Opus 5.5 on Claude". */
export const providerShort: Record<Provider, string> = {
  "claude-subscription": "Claude",
  "codex-subscription": "Codex",
  "antigravity-subscription": "Antigravity",
  "openrouter-key": "OpenRouter",
  "anthropic-key": "Anthropic API",
};

/** Full provider names, for settings and pickers. */
export const providerName: Record<Provider, string> = {
  "claude-subscription": "Claude subscription",
  "codex-subscription": "ChatGPT subscription",
  "antigravity-subscription": "Google Antigravity",
  "openrouter-key": "OpenRouter",
  "anthropic-key": "Anthropic API key",
};

/** Logo files under public/logos, one per provider. */
const providerLogoFile: Record<Provider, string> = {
  "claude-subscription": "/logos/claude.svg",
  "codex-subscription": "/logos/chatgpt.svg",
  "antigravity-subscription": "/logos/antigravity.svg",
  "openrouter-key": "/logos/openrouter.svg",
  "anthropic-key": "/logos/claude.svg",
};

/** The provider's own logo on a white tile, the same in light and dark. */
export const providerLogo = <Msg>(h: Html.H<Msg>, provider: Provider, size: "sm" | "md" = "md") =>
  h.span
    .class("logo-tile", size === "sm" && "logo-tile-sm")
    .attr("aria-hidden", "true")
    .children(h.img.attrs({ src: providerLogoFile[provider], alt: "", width: "22", height: "22" }));

const brandWords = new Map([
  ["gpt", "GPT"],
  ["claude", ""],
  ["openai", ""],
  ["anthropic", ""],
]);

/**
 * A model id as people read it: "claude-opus-5-5" is "Opus 5.5",
 * "gpt-5-codex" is "GPT-5 Codex", "anthropic/claude-sonnet-5.5" is "Sonnet 5.5".
 */
export const modelName = (model: string) => {
  const id = model.split("/").at(-1) ?? model;

  const words = id
    .split("-")
    .map((word) => brandWords.get(word.toLowerCase()) ?? word)
    .filter((word) => word !== "");

  const parts: Array<string> = [];

  for (const word of words) {
    const last = parts.at(-1);

    // Version digits join with a dot: "5", "5" is "5.5". GPT keeps its hyphen.
    if (last !== undefined && /^\d+(\.\d+)?$/.test(word) && /\d$/.test(last))
      parts[parts.length - 1] = `${last}.${word}`;
    else if (last === "GPT" && /^\d/.test(word)) parts[parts.length - 1] = `GPT-${word}`;
    else parts.push(/^\d/.test(word) ? word : `${word.charAt(0).toUpperCase()}${word.slice(1)}`);
  }

  return parts.join(" ");
};

/** "sonnet on Claude", or the bare model when the credential is unknown. */
export const modelLabel = (choice: ModelChoice, credentials: ReadonlyArray<Credential>) => {
  const credential = credentials.find((item) => item.id === choice.credentialId);

  return credential === undefined
    ? modelName(choice.model)
    : `${modelName(choice.model)} on ${providerShort[credential.provider]}`;
};

/** The number at the end of a pull request URL. */
/** The name of the Git host that an address is on. */
export const hostName = (url: string) => {
  const host = /^https?:\/\/([^/]+)/.exec(url)?.[1] ?? "the Git host";

  return host === "github.com" ? "GitHub" : host;
};

export const prNumber = (url: string) => url.split("/").at(-1) ?? "";

const MINUTE = 60_000;

/** "now", "5m", "3h", "2d": compact like a chat list. */
export const ago = (at: number, now: number) => {
  const minutes = Math.floor((now - at) / MINUTE);

  if (minutes < 1) return "now";

  if (minutes < 60) return `${minutes}m`;

  const hours = Math.floor(minutes / 60);

  if (hours < 24) return `${hours}h`;

  return `${Math.floor(hours / 24)}d`;
};

/** "3m 12s", "45s", "1h 4m": how long some work took. */
export const duration = (ms: number) => {
  const seconds = Math.max(0, Math.round(ms / 1000));

  if (seconds < 60) return `${seconds}s`;

  const minutes = Math.floor(seconds / 60);

  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;

  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
};

/** "1.2M", "182k", "640": a token count. */
export const tokenCount = (value: number) =>
  value >= 1_000_000
    ? `${(value / 1_000_000).toFixed(1)}M`
    : value >= 1000
      ? `${Math.round(value / 1000)}k`
      : String(value);

/** "$12.40", "$140", and "<$0.01" for a cost that would round to nothing. */
export const money = (usd: number) => {
  if (usd > 0 && usd < 0.005) return "<$0.01";

  return `$${usd.toFixed(usd >= 100 ? 0 : 2)}`;
};

/** Credits as a whole number, such as "35,533". */
export const creditCount = (credits: number) => Math.round(credits).toLocaleString("en-US");

/** The state pill in a thread header. */
export const statePill = <Msg>(h: Html.H<Msg>, state: ThreadState, label = stateLabel[state]) =>
  h.span
    .class("pill", `pill-${state}`)
    .children(
      state === "WaitingOnYou"
        ? h.span.class("dot-signal")
        : icon(h, state === "ReadyForReview" ? "ready" : "clock", 12, 2.2),
      label,
    );

export const field = <Msg>(
  h: Html.H<Msg>,
  label: string,
  control: View.Content<Msg, never>,
  hint?: string,
) =>
  h.label
    .class("field")
    .children(
      h.span.class("field-label").children(label),
      control,
      hint === undefined ? null : h.span.class("field-hint").children(hint),
    );
