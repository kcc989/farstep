import * as Effect from "effect/Effect";
import * as Equal from "effect/Equal";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { Command } from "effect/ui";
import * as Session from "./Session.ts";

/**
 * What a person typed in a form of a window and did not save, kept on this device, one for each
 * form. A wrong key closes the window, and the text is there when they come back. It goes away
 * with Save, Discard and Cancel, and with the sign-in, because the key has the owner in it
 * (`Session.keptKeys`).
 */
const keyOf = (form: string) => `farstep.form.${Session.KEPT}${Session.owner() ?? ""}".${form}`;

type Json<A> = Schema.Codec<A, unknown>;

export const readForm = <A>(form: string, schema: Json<A>): A | null => {
  try {
    return Option.getOrNull(
      Schema.decodeUnknownOption(Schema.fromJsonString(schema))(
        globalThis.localStorage.getItem(keyOf(form)),
      ),
    );
  } catch {
    return null;
  }
};

const write = (form: string, text: string | null) => {
  try {
    if (text === null) globalThis.localStorage.removeItem(keyOf(form));
    else globalThis.localStorage.setItem(keyOf(form), text);
  } catch {
    // Nothing to keep it in.
  }
};

const KeepForm = Command.make(
  "farstep/KeepForm",
  { args: { form: Schema.String, text: Schema.NullOr(Schema.String) } },
  ({ form, text }) => Effect.sync(() => write(form, text)),
);

/** Never for the value of a secret: that is for `holdForm`. */
export const keepForm = <A>(form: string, schema: Json<A>, value: A) =>
  KeepForm.make({ form, text: Schema.encodeSync(Schema.fromJsonString(schema))(value) }).pipe(
    Command.asNoop,
  );

export const forgetForm = (form: string) =>
  KeepForm.make({ form, text: null }).pipe(Command.asNoop);

const held = new Map<string, unknown>();

/**
 * What must not or cannot go to the storage of the browser, such as the value of a secret or a
 * file. It lasts as long as the page.
 */
export const heldForm = <A>(form: string, schema: Schema.Schema<A>): A | null => {
  const value = held.get(form);

  return Schema.is(schema)(value) ? value : null;
};

const HoldForm = Command.make(
  "farstep/HoldForm",
  { args: { form: Schema.String, value: Schema.Unknown } },
  ({ form, value }) => Effect.sync(() => void held.set(form, value)),
);

export const holdForm = <A>(form: string, value: A) =>
  HoldForm.make({ form, value }).pipe(Command.asNoop);

/** Drops all that is kept of a form. */
export const discardForm = (form: string) =>
  Effect.sync(() => {
    write(form, null);
    held.delete(form);
  });

/**
 * A change of something that others change too, such as a list. `from` is what was saved when the
 * person changed it: when that is no longer so, a Save of `to` would undo the work of others.
 */
export const Change = <S extends Schema.Top>(of: S) => Schema.Struct({ from: of, to: of });

/** A changed list on top of the list as it is now: what others added or took away stays so. */
export const onTopOf = <A extends { readonly slug: string }>(
  { from, to }: { readonly from: ReadonlyArray<A>; readonly to: ReadonlyArray<A> },
  saved: ReadonlyArray<A>,
): ReadonlyArray<A> => {
  const has = (list: ReadonlyArray<A>, { slug }: A) => list.some((item) => item.slug === slug);

  return [
    ...saved.filter((item) => has(to, item) || !has(from, item)),
    ...to.filter((item) => !has(from, item) && !has(saved, item)),
  ];
};

export const stillHolds = <A>(change: { from: A; to: A } | undefined, saved: A) =>
  change !== undefined && Equal.equals(change.from, saved) ? change.to : undefined;
