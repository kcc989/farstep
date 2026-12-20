/**
 * Splits a terminal's output into lines. A terminal UI often leaves its last
 * line open (a prompt, a spinner, an error it shows before it waits), so a
 * line that stays open across two ticks also goes out, marked partial.
 */
export type Event =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "tick" }
  | { readonly kind: "end" };

export interface Line {
  readonly text: string;
  /** Still open: the terminal may add to it. Never read a token or a link from it. */
  readonly partial: boolean;
}

export interface State {
  readonly open: string;
  /** The open line as the last tick saw it. */
  readonly seen: string;
  /** The open line as it last went out partial, so it does not go out twice. */
  readonly sent: string;
}

export const END: Event = { kind: "end" };

export const TICK: Event = { kind: "tick" };

export const initial = (): State => ({ open: "", seen: "", sent: "" });

const NEWLINE = /\r\n|\r|\n/;

export const step = (state: State, event: Event): readonly [State, ReadonlyArray<Line>] => {
  if (event.kind === "text") {
    const parts = (state.open + event.text).split(NEWLINE);
    const open = parts.pop() ?? "";

    const closed = parts.filter(
      (text, index) => !(index === 0 && state.sent !== "" && text === state.sent),
    );

    return [
      { open, seen: "", sent: parts.length > 0 ? "" : state.sent },
      closed.map((text) => ({ text, partial: false })),
    ];
  }

  if (event.kind === "tick") {
    const quiet = state.open !== "" && state.open === state.seen && state.open !== state.sent;

    return quiet
      ? [{ ...state, sent: state.open }, [{ text: state.open, partial: true }]]
      : [{ ...state, seen: state.open }, []];
  }

  return state.open === "" || state.open === state.sent
    ? [state, []]
    : [state, [{ text: state.open, partial: false }]];
};
