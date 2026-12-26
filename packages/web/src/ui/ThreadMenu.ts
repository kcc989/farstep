import { isUnread } from "@farstep/contract/Inbox";
import { isAside, type ThreadSummary } from "@farstep/contract/Thread";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Command, type View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { type ContextMenuParts, Menu } from "effect/ui/kit";
import { icon } from "./Icons.ts";

/** The menu of a thread in a list: a right click, the Menu key, or a long press opens it. */

interface Row {
  /** What `Picked` says. */
  readonly value: string;
  readonly label: string;
  /** The key that picks it, as the menu shows it: see `KEYS`. */
  readonly key?: string;
  /** Gray, at the right. */
  readonly note?: string;
}

/**
 * With a size, the browser opens a window and not a tab. It has the size of the Mac app's window for
 * a thread, which has room for the thread alone (`ROOM_FOR_TWO`).
 */
export const OpenWindow = Command.make(
  "farstep/OpenThreadWindow",
  { args: { href: Schema.String } },
  ({ href }) =>
    Effect.sync(() => {
      globalThis.open(href, "_blank", "noopener,width=900,height=820");
    }),
);

const DAY = 24 * 60 * 60_000;

/** Reminders of another day come in the morning. */
const MORNING = 9;

const morningIn = (days: number, now: number) => {
  const at = new Date(now);

  at.setDate(at.getDate() + days);
  at.setHours(MORNING, 0, 0, 0);

  return at.getTime();
};

/** The times that the menu offers. */
export const reminderTimes = (now: number) => [
  { value: "remind-hours", label: "In 3 hours", at: now + 3 * 60 * 60_000 },
  { value: "remind-day", label: "Tomorrow", at: morningIn(1, now) },
  { value: "remind-days", label: "In 3 days", at: morningIn(3, now) },
  { value: "remind-week", label: "In a week", at: morningIn(7, now) },
];

/** "3:30 PM" today, "Fri, 9:00 AM" this week, then "Jan 9". */
export const reminderText = (at: number, now: number) => {
  if (at - now > 6 * DAY)
    return new Date(at).toLocaleDateString(undefined, { month: "short", day: "numeric" });

  const today = new Date(at).toDateString() === new Date(now).toDateString();

  const clock = { hour: "numeric", minute: "2-digit" } as const;

  return new Date(at).toLocaleString(undefined, today ? clock : { weekday: "short", ...clock });
};

/** What the menu has for a thread, group by group. */
const groupsOf = (thread: ThreadSummary, attached: boolean): ReadonlyArray<ReadonlyArray<Row>> => {
  const resolved = thread.state === "Resolved";

  return [
    [
      { value: "open", label: "Open in new window", key: "O" },
      { value: "share", label: "Share" },
    ],
    [
      ...(isUnread(thread) ? [{ value: "read", label: "Mark as read" }] : []),
      ...(attached
        ? [
            {
              value: "attachments",
              label: thread.attachmentsHidden === true ? "Show attachments" : "Hide attachments",
            },
          ]
        : []),
      { value: "rename", label: "Rename", key: "R" },
      { value: "pin", label: thread.starred === true ? "Unpin" : "Pin", key: "P" },
      ...(resolved
        ? []
        : [
            {
              value: "remind",
              label: thread.reminder === undefined ? "Add a reminder" : "Change the reminder",
            },
          ]),
      { value: "resolve", label: resolved ? "Reopen" : "Resolve", key: "A" },
    ],
    [{ value: "delete", label: "Delete", key: "⌫" }],
  ];
};

const DELETE_NOW: Row = { value: "delete-now", label: "Delete thread" };

export interface ThreadMenuState {
  readonly thread: ThreadSummary;
  /** It has a change or a page that its row can show. */
  readonly attached: boolean;
  /** Delete was picked, and the menu asks again. */
  readonly confirm: boolean;
  /** The open list beside the menu. */
  readonly side: "share" | "remind" | null;
  readonly now: number;
}

/** All rows, for the kit: it needs them apart from the view. */
export const threadMenuItems = ({ attached, confirm, thread }: ThreadMenuState) =>
  confirm ? [DELETE_NOW] : groupsOf(thread, attached).flat();

const KEYS: ReadonlyMap<string, string> = new Map([
  ["o", "open"],
  ["r", "rename"],
  ["p", "pin"],
  ["a", "resolve"],
  ["backspace", "delete"],
  // The other key of that name.
  ["delete", "delete"],
]);

/** What a key picks while the menu is open, if anything. */
export const threadMenuKey = (key: string) => KEYS.get(key.toLowerCase());

const sideRows = (state: ThreadMenuState, side: "share" | "remind"): ReadonlyArray<Row> =>
  side === "share"
    ? [
        { value: "link", label: "Copy link" },
        { value: "public", label: "Public link" },
      ]
    : [
        ...reminderTimes(state.now).map(({ at, label, value }) => ({
          value,
          label,
          note: reminderText(at, state.now),
        })),
        ...(state.thread.reminder === undefined
          ? []
          : [
              {
                value: "remind-none",
                label: isAside(state.thread) ? "Remove the reminder" : "Done",
              },
            ]),
      ];

/** The panel of the open menu, with the lists beside it. */
export const threadMenuPanel = <Msg>(
  h: Html.H<Msg>,
  menu: ContextMenuParts,
  state: ThreadMenuState,
  on: {
    readonly picked: (value: string) => Msg;
    readonly side: (side: ThreadMenuState["side"]) => Msg;
  },
): ReadonlyArray<View.Content<Msg, never>> => {
  const content = (row: Row) => [
    h.span.class("model-menu-name").children(row.label),
    row.key === undefined && row.note === undefined
      ? null
      : h.span
          .class("model-menu-key")
          .attr("aria-hidden", row.key === undefined ? undefined : "true")
          .children(row.key ?? row.note ?? ""),
  ];

  const plain = (row: Row) =>
    menu
      .item({ element: h.div, value: row.value, closeOnClick: row.value !== "delete" })
      .key(row.value)
      .class("model-menu-row dropdown-row", row.value.startsWith("delete") && "danger")
      .children(content(row));

  const opener = (row: Row, side: "share" | "remind") => {
    const rows = sideRows(state, side);

    return Menu(h, {
      key: `side-${side}`,
      props: { open: state.side === side, items: rows, parentItem: row.value, sideOffset: 4 },
      onEmit: {
        RequestedOpen: () => on.side(side),
        RequestedClose: () => on.side(null),
        Picked: ({ value }) => on.picked(value),
        Highlighted: () => undefined,
        RequestedQuery: () => undefined,
        Settled: () => undefined,
      },
      view: (list) =>
        h.div.children(
          menu
            .item({ element: list.submenuTrigger(h.div), value: row.value })
            .class("model-menu-row dropdown-row")
            .children(
              h.span.class("model-menu-name").children(row.label),
              h.span.class("model-menu-chevron").children(icon(h, "chevronRight", 14, 2)),
            ),
          list
            .positioner(h.div)
            .class("dropdown-layer")
            .children(
              list
                .popup(h.div)
                .class("dropdown-panel thread-context-menu")
                .children(
                  rows.map((item) =>
                    list
                      .item({ element: h.div, value: item.value })
                      .key(item.value)
                      .class("model-menu-row dropdown-row")
                      .children(content(item)),
                  ),
                ),
            ),
        ),
    });
  };

  const rows = state.confirm
    ? [
        h.p
          .key("warn")
          .class("thread-menu-warn")
          .children("Delete this thread and its transcript? This cannot be undone."),
        plain(DELETE_NOW),
      ]
    : groupsOf(state.thread, state.attached).flatMap((group, index) => [
        index === 0 ? null : menu.separator(h.div).key(`line-${index}`).class("model-menu-divider"),
        ...group.map((row) =>
          row.value === "share" || row.value === "remind" ? opener(row, row.value) : plain(row),
        ),
      ]);

  return [
    menu.backdrop(h.div).class("dropdown-scrim"),
    menu
      .positioner(h.div)
      .class("dropdown-layer")
      .children(
        menu
          .popup(h.div)
          .class("dropdown-panel thread-context-menu")
          .attr("aria-label", state.thread.title)
          .children(menu.mounted ? rows : null),
      ),
  ];
};
