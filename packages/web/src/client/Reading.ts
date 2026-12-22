import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { Command } from "effect/ui";

/** What this device remembers: how much of the agent's work shows, suggestions, notifications. */

/** Normal folds the steps, Thinking adds what the model thought, Verbose opens every step. */
export const Detail = Schema.Literals(["normal", "thinking", "verbose"]);

export type Detail = typeof Detail.Type;

export const detailLabel: Record<Detail, string> = {
  normal: "Normal",
  thinking: "Thinking",
  verbose: "Everything",
};

const DETAIL_KEY = "farstep.detail";

const SUGGEST_KEY = "farstep.suggest";

const read = (key: string) => {
  try {
    return globalThis.localStorage.getItem(key);
  } catch {
    return null;
  }
};

const write = (key: string, value: string) =>
  Effect.sync(() => {
    try {
      globalThis.localStorage.setItem(key, value);
    } catch {
      // This browser window keeps nothing.
    }
  });

export const detail = (): Detail =>
  Option.getOrElse(Schema.decodeUnknownOption(Detail)(read(DETAIL_KEY)), () => "normal");

export const suggests = () => read(SUGGEST_KEY) !== "off";

export const SaveDetail = Command.make(
  "farstep/SaveDetail",
  { args: { detail: Detail } },
  ({ detail: value }) => write(DETAIL_KEY, value),
);

export const SaveSuggests = Command.make(
  "farstep/SaveSuggests",
  { args: { on: Schema.Boolean } },
  ({ on }) => write(SUGGEST_KEY, on ? "on" : "off"),
);

export const nextDetail = (value: Detail): Detail => {
  const at = Detail.literals.indexOf(value);

  return Detail.literals[(at + 1) % Detail.literals.length] ?? "normal";
};

/** What a system notification can be about; the kinds of the contract's `Notification`. */
export const NoticeKind = Schema.Literals(["WaitingOnYou", "ReadyForReview"]);

export type NoticeKind = typeof NoticeKind.Type;

const noticeKey = (kind: NoticeKind) => `farstep.notify.${kind}`;

/** Whether this device wants notifications of a kind. All are on until turned off. */
export const notifies = (kind: NoticeKind) => read(noticeKey(kind)) !== "off";

/** Keep the wanted kinds; the others go off. */
export const SaveNotifies = Command.make(
  "farstep/SaveNotifies",
  { args: { kinds: Schema.Array(NoticeKind) } },
  ({ kinds }) =>
    Effect.forEach(
      NoticeKind.literals,
      (kind) => write(noticeKey(kind), kinds.includes(kind) ? "on" : "off"),
      { discard: true },
    ),
);
