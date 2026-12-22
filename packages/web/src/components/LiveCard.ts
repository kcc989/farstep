import { Card, cardOf, isDue, paceOf, refreshOf } from "@farstep/contract/Card";
import * as Duration from "effect/Duration";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Command, Component, Subscription, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { RefreshCard } from "../client/Rpc.ts";
import { cardView, stampOf } from "../ui/Cards.ts";

/**
 * A card in an answer that can read its facts again from their source, with no model
 * turn: by its refresh button, and by itself while its facts still change (a live game,
 * a forecast). The thread keeps the card as the agent got it; the newer facts live here,
 * and a line under the card says when they are newer than the answer's text.
 */

const Message = UiSchema.TaggedEnum({
  ClickedRefresh: {},
  Ticked: {},
  Refreshed: { output: Schema.NullOr(Schema.String), at: Schema.Number },
});

/** The command that reads a card again, when its kind can be. */
const readAgain = (card: Card, input: string) =>
  Option.map(refreshOf(card, input), (request) =>
    RefreshCard.make(request).pipe(
      Command.match({
        onSuccess: (value) => Message.Refreshed({ output: value.output, at: value.at }),
        onFailure: () => Message.Refreshed({ output: null, at: 0 }),
      }),
    ),
  );

const LiveCardNoDeps = Html.component({
  name: "LiveCard",
  props: Schema.Struct({
    card: Card,
    /** When the agent's tool read the card. */
    at: Schema.Number,
    /** The input of the tool call that made the card; empty when it is not known. */
    input: Schema.String,
  }),
  model: Schema.Struct({
    fresh: Schema.NullOr(Schema.Struct({ card: Card, at: Schema.Number })),
    failed: Schema.Boolean,
  }),
  message: Message,
}).make({
  init: () => ({ fresh: null, failed: false }),
  update: {
    ClickedRefresh: ($) =>
      Option.match(readAgain($.model.fresh?.card ?? $.props.card, $.props.input), {
        onNone: () => $.model,
        onSome: (command) => $.evolve({ failed: false }).run(command),
      }),
    // The clock asks only for a card that is due, and only while the page shows.
    Ticked: ($) => {
      const shown = $.model.fresh ?? { card: $.props.card, at: $.props.at };

      if (globalThis.document.hidden || !isDue(shown.card, shown.at, Date.now())) return $.model;

      return Option.match(readAgain(shown.card, $.props.input), {
        onNone: () => $.model,
        onSome: (command) => $.evolve({}).run(command),
      });
    },
    Refreshed: ($, { output, at }) => {
      const card = output === null ? Option.none() : cardOf(output);

      return Option.match(card, {
        onNone: () => $.evolve({ failed: true }),
        onSome: (value) => $.evolve({ fresh: { card: value, at }, failed: false }),
      });
    },
  },
  subscriptions: ({ model, props }) => {
    const pace = paceOf(model.fresh?.card ?? props.card);

    return [
      pace !== null &&
        Subscription.make(
          `card-clock-${pace}`,
          Stream.tick(Duration.millis(pace)).pipe(Stream.as(Message.Ticked())),
        ),
    ];
  },
  view: (h, model) => {
    const { props } = h;
    const shown = model.fresh ?? { card: props.card, at: props.at };
    const now = Date.now();

    const live = Option.isNone(refreshOf(shown.card, props.input))
      ? null
      : {
          stamp: stampOf(shown.at, now),
          busy: h.isRunning(RefreshCard),
          refresh: Message.ClickedRefresh(),
        };

    const note = [
      model.failed ? "Could not refresh." : "",
      model.fresh === null
        ? ""
        : `Updated ${stampOf(model.fresh.at, now)}. The answer below is from ${stampOf(props.at, now)}.`,
    ].filter((part) => part !== "");

    return h.div
      .class("live-card-box")
      .children(
        cardView(h, shown.card, live),
        note.length === 0 ? null : h.div.class("live-card-note").children(note.join(" ")),
      );
  },
});

export const LiveCard = LiveCardNoDeps.pipe(Component.provide([RefreshCard.layer]));
