import type { Provider } from "@farstep/contract/Credential";

/**
 * Chat titles from a small model on the owner's own credential.
 *
 * Only Mode A credentials write titles: a Mode B subscription token never
 * leaves its vendor CLI, and the CLI is not a model proxy. With no Mode A
 * credential the chat keeps its first line (fallbackChatTitle).
 */
export const TITLE_MODELS: Partial<Record<Provider, string>> = {
  "codex-subscription": "gpt-6-luna",
  "openrouter-key": "openai/gpt-6-luna",
  "anthropic-key": "claude-haiku-5-5",
};

/** Codex first: a subscription costs the owner nothing per call. */
export const TITLE_PROVIDER_ORDER: ReadonlyArray<Provider> = [
  "codex-subscription",
  "openrouter-key",
  "anthropic-key",
];

export const TITLE_MAX_LENGTH = 60;

/** The message the model sees is cut to this many characters. */
export const TITLE_INPUT_LIMIT = 4000;

export const TITLE_SYSTEM = `You write the title of a chat from its first message.
Rules:
- 2 to 6 words, in the language of the message.
- Sentence case: capitalize only the first word and proper names.
- Name the topic or the goal. Lead with a verb when the message asks for work.
- No quotes, no ending period, no emoji, no "Chat about" or "Question about".
- Reply with the title only.`;

export const titlePrompt = (message: string) =>
  `First message:\n\n${message.slice(0, TITLE_INPUT_LIMIT)}`;

/** The model's answer as a title, or null when it is not usable. */
export const cleanTitle = (raw: string): string | null => {
  const line =
    raw
      .split("\n")
      .map((part) => part.trim())
      .find((part) => part !== "") ?? "";

  const title = line
    .replace(/^(title|chat title)\s*:\s*/i, "")
    .replace(/^[*_#\s]+|[*_\s]+$/g, "")
    .replace(/^["'“‘`]+|["'”’`]+$/g, "")
    .replace(/[.。]+$/, "")
    .trim();

  if (title === "") return null;

  return title.length > TITLE_MAX_LENGTH ? `${title.slice(0, TITLE_MAX_LENGTH - 3)}...` : title;
};

/**
 * The credentials to try for a title, in order: the chat's own when it can,
 * then the others by TITLE_PROVIDER_ORDER. The next is tried when one fails.
 */
export const titleCandidates = <C extends { readonly id: string; readonly provider: Provider }>(
  chosen: string | null,
  owned: ReadonlyArray<C>,
): ReadonlyArray<C> => {
  const able = owned.filter((item) => TITLE_MODELS[item.provider] !== undefined);
  const own = able.filter((item) => item.id === chosen);

  const rest = TITLE_PROVIDER_ORDER.flatMap((provider) =>
    able.filter((item) => item.provider === provider && item.id !== chosen),
  );

  return [...own, ...rest];
};

/** How often chats that missed a title are tried again. */
export const TITLE_SWEEP_EVERY_MS = 10 * 60 * 1000;

/** At most this many recent chats are looked at in one sweep. */
export const TITLE_SWEEP_LIMIT = 20;
