import * as Schema from "effect/Schema";

/** Response styles, as in the Claude apps' styles and Claude Code's output styles. */
export const ResponseStyle = Schema.Literals(["normal", "concise", "explanatory", "formal"]);

export type ResponseStyle = typeof ResponseStyle.Type;

/** The owner's standing preferences: they go into every prompt of every project and chat. */
export const Preferences = Schema.Struct({
  /** What agents should know about the owner and how they want answers. */
  instructions: Schema.String,
  style: ResponseStyle,
  /**
   * The person's IANA time zone, such as "Europe/London". "" is the zone of the device they
   * used last. A save without this key, from an older app, keeps the stored value; the same
   * holds for the two below.
   */
  timeZone: Schema.optionalKey(Schema.String),
  /** Who the commits of the person's agents are by. "" is Farstep. */
  commitName: Schema.optionalKey(Schema.String),
  commitEmail: Schema.optionalKey(Schema.String),
});

export type Preferences = typeof Preferences.Type;

export const DEFAULT_PREFERENCES: Preferences = { instructions: "", style: "normal" };

/** Preferences as storage holds them: the style may be one that Farstep no longer has. */
export const StoredPreferences = Schema.Struct({
  ...Preferences.fields,
  style: Schema.String,
});

/** The saved preferences, with a removed style read as "normal" and the instructions kept. */
export const fromStored = ({ style, ...rest }: typeof StoredPreferences.Type): Preferences => ({
  ...rest,
  style: Schema.is(ResponseStyle)(style) ? style : DEFAULT_PREFERENCES.style,
});

export const PREFERENCES_LIMIT = 4000;

/** The author of commits when the person set none. */
export const DEFAULT_COMMIT = {
  name: "Farstep",
  email: "farstep@users.noreply.github.com",
} as const;

export const CommitAuthor = Schema.Struct({ name: Schema.String, email: Schema.String });

export type CommitAuthor = typeof CommitAuthor.Type;

export const commitAuthor = (preferences: Preferences): CommitAuthor => ({
  name: preferences.commitName?.trim() || DEFAULT_COMMIT.name,
  email: preferences.commitEmail?.trim() || DEFAULT_COMMIT.email,
});

export const isTimeZone = (zone: string) => {
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone: zone }).resolvedOptions().timeZone !== "";
  } catch {
    return false;
  }
};

/** Why these preferences cannot be saved, or null. */
export const preferencesProblem = (preferences: Preferences): string | null => {
  const zone = preferences.timeZone?.trim() ?? "";
  const name = preferences.commitName?.trim() ?? "";
  const email = preferences.commitEmail?.trim() ?? "";

  if (preferences.instructions.length > PREFERENCES_LIMIT)
    return `Keep preferences under ${PREFERENCES_LIMIT} characters.`;

  if (zone !== "" && !isTimeZone(zone))
    return `Unknown time zone ${zone}. Use a name such as Europe/London.`;

  // Git does not take these characters in a name.
  if (name.length > 100 || /[<>\n\r]/.test(name))
    return "Use a shorter commit name, without < or >.";

  if (email !== "" && (email.length > 200 || !/^[^\s<>@]+@[^\s<>@]+$/.test(email)))
    return "That commit email is not an email address.";

  return null;
};

export const STYLE_LABEL = {
  normal: "Normal",
  concise: "Concise",
  explanatory: "Explanatory",
  formal: "Formal",
} as const satisfies Record<ResponseStyle, string>;

export const STYLE_HINT = {
  normal: "The default voice.",
  concise: "Shorter answers, fewer words.",
  explanatory: "Explains the why behind choices, with short insights.",
  formal: "Clear, polished and professional.",
} as const satisfies Record<ResponseStyle, string>;

const STYLE_PROMPT = {
  normal: "",
  concise:
    "Answer as briefly as you can without losing anything the owner needs. Leave out preamble, recaps and pleasantries.",
  explanatory:
    "When you make a choice in code or in an answer, explain the reason in one or two short sentences, so the owner learns the codebase and the trade-offs as you work.",
  formal: "Write in a clear, polished and professional register. Avoid slang and casual phrasing.",
} as const satisfies Record<ResponseStyle, string>;

/** The preferences section of a prompt, or "" when there is nothing to say. */
export const preferencesPrompt = (preferences: Preferences) => {
  const parts = [
    preferences.instructions.trim() === ""
      ? ""
      : `The owner's preferences, written by the owner. Follow them unless a task says otherwise:\n${preferences.instructions.trim()}`,
    STYLE_PROMPT[preferences.style] === ""
      ? ""
      : `Response style (${STYLE_LABEL[preferences.style]}): ${STYLE_PROMPT[preferences.style]}`,
  ].filter((part) => part !== "");

  return parts.length === 0 ? "" : `# Owner preferences\n${parts.join("\n\n")}`;
};
