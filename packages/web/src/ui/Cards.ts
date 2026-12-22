import {
  Card,
  type Game,
  type Place,
  type Side,
  type Sky,
  TILE,
  mapFrame,
  mercator,
  skyLabel,
  skyOf,
} from "@farstep/contract/Card";
import type { Html } from "effect/ui/html";
import { type IconName, icon } from "./Icons.ts";

/**
 * The cards an answer can carry: a forecast, a scoreboard, a map. Each one is a
 * fixed design drawn from the facts a `cards` tool returned (contract Card.ts).
 */

type CardOf<Tag extends Card["_tag"]> = Extract<Card, { _tag: Tag }>;

/**
 * How current a card is, and the way to read it again: the time of its facts, whether a
 * read runs now, and the message of the refresh button.
 */
export type Live<Msg> = {
  readonly stamp: string;
  readonly busy: boolean;
  readonly refresh: Msg;
};

/** "As of 9:31 AM" for facts of today, "As of Dec 21, 11:02 PM" for older ones. */
export const stampOf = (at: number, now: number) => {
  const time = new Date(at);
  const clock = time.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

  return time.toDateString() === new Date(now).toDateString()
    ? clock
    : `${time.toLocaleDateString(undefined, { month: "short", day: "numeric" })}, ${clock}`;
};

/** The time of a card's facts and its refresh button, after the name of the source. */
const liveTail = <Msg>(h: Html.H<Msg>, live: Live<Msg> | null) =>
  live === null
    ? []
    : [
        ` · as of ${live.stamp}`,
        h.button
          .class("live-card-refresh", live.busy && "live-card-busy")
          .attr("type", "button")
          .attr("aria-label", "Refresh")
          .attr("title", "Refresh")
          .disabled(live.busy)
          .on("click", live.refresh)
          .children(icon(h, "reload", 13, 2)),
      ];

/* ---------- Weather ---------- */

const SKY_ICON: Record<Sky, IconName> = {
  clear: "sun",
  partly: "cloudSun",
  cloudy: "cloud",
  fog: "fog",
  rain: "cloudRain",
  snow: "cloudSnow",
  storm: "cloudBolt",
};

/** The height of the curve's chart in CSS pixels, as styles.css sets it. */
const CHART = 96;

/** The most days one card draws; the answer's text has the rest. */
const MAX_DAYS = 8;

const weekday = (date: string) =>
  new Date(`${date}T12:00:00Z`).toLocaleDateString(undefined, {
    weekday: "short",
    timeZone: "UTC",
  });

const WET_SKIES: ReadonlySet<Sky> = new Set(["rain", "snow", "storm"]);

const weatherView = <Msg>(h: Html.H<Msg>, card: CardOf<"Weather">, live: Live<Msg> | null) => {
  const days = card.days.slice(0, MAX_DAYS);
  const highs = days.map((day) => day.high);
  const low = Math.min(...highs);
  const span = Math.max(...highs) - low;

  // The curve runs through each day's high, between 30% and 72% of the chart's height.
  const points = days.map((day, index) => ({
    x: index * 100 + 50,
    y: span === 0 ? 52 : 72 - ((day.high - low) / span) * 42,
  }));

  const [first] = points;
  const last = points.at(-1);
  const width = days.length * 100;

  const curve =
    first === undefined || last === undefined
      ? ""
      : [
          `M0 ${first.y}L${first.x} ${first.y}`,
          ...points.slice(1).map((point, index) => {
            const before = points[index] ?? point;

            return `C${before.x + 50} ${before.y} ${point.x - 50} ${point.y} ${point.x} ${point.y}`;
          }),
          `L${width} ${last.y}`,
        ].join("");

  const now = skyOf(card.now.code);

  return h.div
    .class("live-card weather", `sky-${card.now.day ? now : "night"}`)
    .attr("role", "group")
    .attr("aria-label", `Weather for ${card.place}`)
    .children(
      h.div
        .class("weather-now")
        .children(
          h.div.class("weather-place").children(card.place),
          h.div.class("weather-temp").children(`${card.now.temp}°`),
          h.div
            .class("weather-line")
            .children(
              h.span.children(
                `${skyLabel(card.now.code)} · Feels like ${card.now.feels}°${card.unit}`,
              ),
              h.span
                .class("weather-source")
                .children(`Weather data from ${card.source}`, liveTail(h, live)),
            ),
        ),
      days.length === 0
        ? null
        : h.div.class("weather-days").children(
            h.svg
              .class("weather-curve")
              .attrs({
                viewBox: `0 0 ${width} 100`,
                preserveAspectRatio: "none",
                "aria-hidden": "true",
              })
              .children(
                h.path.attrs({ d: `${curve}L${width} 100L0 100Z`, class: "weather-area" }),
                h.path.attrs({ d: curve, class: "weather-stroke" }),
              ),
            days.map((day, index) => {
              const sky = skyOf(day.code);
              const wet = day.wet !== null && day.wet >= 40 && WET_SKIES.has(sky);

              return h.div
                .key(day.date)
                .class("weather-day")
                .attr("title", `${skyLabel(day.code)}, low ${day.low}°`)
                .children(
                  h.span
                    .class("weather-high")
                    .style({
                      top: `${Math.round((points[index]?.y ?? 50) * (CHART / 100)) - 27}px`,
                    })
                    .children(`${day.high}°`),
                  h.span.class("weather-name").children(weekday(day.date)),
                  h.span
                    .class("weather-mark")
                    .children(
                      icon(
                        h,
                        wet ? (sky === "snow" ? "cloudSnow" : "drop") : SKY_ICON[sky],
                        15,
                        1.8,
                      ),
                      wet ? `${day.wet}%` : null,
                    ),
                );
            }),
          ),
    );
};

/* ---------- Scores ---------- */

const dayTitle = (date: string) =>
  /^\d{4}-\d{2}-\d{2}/.test(date)
    ? new Date(`${date.slice(0, 10)}T12:00:00Z`).toLocaleDateString(undefined, {
        weekday: "short",
        month: "short",
        day: "numeric",
        timeZone: "UTC",
      })
    : "";

const startTime = (start: string) => {
  const at = new Date(start);

  return Number.isNaN(at.getTime())
    ? ""
    : at.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
};

const sideRow = <Msg>(h: Html.H<Msg>, side: Side, game: Game) =>
  h.div.class("game-side", game.state === "final" && !side.winner && "game-lost").children(
    h.span.class("game-logo").children(
      h.span.class("game-logo-letter").children(side.short.slice(0, 1)),
      // An image that did not load takes no room, so the letter under it shows.
      side.logo === null
        ? null
        : h.span.class("game-logo-image").children(
            h.img.attrs({
              src: side.logo,
              alt: "",
              loading: "lazy",
              referrerpolicy: "no-referrer",
            }),
          ),
    ),
    h.span.class("game-team").children(side.name),
    side.record === "" ? null : h.span.class("game-record").children(side.record),
    h.span.class("game-score").children(side.score),
  );

const gameView = <Msg>(h: Html.H<Msg>, game: Game) => {
  const status =
    game.state === "before" ? startTime(game.start) || game.detail : game.detail || "Final";

  const body = [
    h.div
      .class("game-sides")
      .children(
        sideRow(h, game.away, game),
        sideRow(h, game.home, game),
        game.situation === undefined
          ? null
          : h.div.class("game-situation").children(game.situation),
      ),
    h.div
      .class("game-status", game.state === "live" && "game-live")
      .children(game.state === "live" ? h.span.class("game-dot") : null, status),
  ];

  return game.link === null
    ? h.div.key(game.id).class("game").children(body)
    : h.a
        .key(game.id)
        .class("game")
        .attr("href", game.link)
        .attr("target", "_blank")
        .attr("rel", "noreferrer")
        .children(body);
};

const scoresView = <Msg>(h: Html.H<Msg>, card: CardOf<"Scores">, live: Live<Msg> | null) =>
  h.div
    .class("live-card scores", card.games.length === 1 && "scores-one")
    .attr("role", "group")
    .attr("aria-label", `${card.league} scores`)
    .children(
      h.div
        .class("live-card-head")
        .children(
          h.span.class("live-card-title").children(card.league),
          h.span.class("live-card-sub").children(dayTitle(card.date)),
          h.span.class("spacer"),
          h.span.class("live-card-sub").children(`Scores from ${card.source}`, liveTail(h, live)),
        ),
      h.div.class("games").children(card.games.map((game) => gameView(h, game))),
    );

/* ---------- Map ---------- */

/** The box the places must fit in, smaller than the card so no pin sits on an edge. */
const FIT = { width: 300, height: 150 };

/** How far the tiles reach from the center, so a wide card has no gap. */
const REACH = { x: 420, y: 150 };

const placeLink = (place: Place) =>
  `https://www.openstreetmap.org/?mlat=${place.lat}&mlon=${place.lon}#map=16/${place.lat}/${place.lon}`;

const mapView = <Msg>(h: Html.H<Msg>, card: CardOf<"Map">) => {
  const frame = mapFrame(card.places, FIT.width, FIT.height);
  const center = mercator(frame.lat, frame.lon, frame.zoom);
  const count = 2 ** frame.zoom;

  const columns = Array.from(
    {
      length: Math.floor((center.x + REACH.x) / TILE) - Math.floor((center.x - REACH.x) / TILE) + 1,
    },
    (_, index) => Math.floor((center.x - REACH.x) / TILE) + index,
  );

  const rows = Array.from(
    {
      length: Math.floor((center.y + REACH.y) / TILE) - Math.floor((center.y - REACH.y) / TILE) + 1,
    },
    (_, index) => Math.floor((center.y - REACH.y) / TILE) + index,
  ).filter((row) => row >= 0 && row < count);

  const many = card.places.length > 1;

  return h.div
    .class("live-card map")
    .attr("role", "group")
    .attr("aria-label", card.title)
    .children(
      h.div.class("map-view").children(
        rows.flatMap((row) =>
          columns.map((column) =>
            h.span
              .key(`${column}-${row}`)
              .class("map-tile")
              .style({
                left: `calc(50% + ${Math.round(column * TILE - center.x)}px)`,
                top: `calc(50% + ${Math.round(row * TILE - center.y)}px)`,
                backgroundImage: `url("https://tile.openstreetmap.org/${frame.zoom}/${((column % count) + count) % count}/${row}.png")`,
              }),
          ),
        ),
        card.places.map((place, index) => {
          const at = mercator(place.lat, place.lon, frame.zoom);

          return h.a
            .key(`pin-${index}`)
            .class("map-pin")
            .attr("href", placeLink(place))
            .attr("target", "_blank")
            .attr("rel", "noreferrer")
            .attr("title", place.name)
            .style({
              left: `calc(50% + ${Math.round(at.x - center.x)}px)`,
              top: `calc(50% + ${Math.round(at.y - center.y)}px)`,
            })
            .children(h.span.children(many ? String(index + 1) : ""));
        }),
        h.a
          .class("map-credit")
          .attr("href", "https://www.openstreetmap.org/copyright")
          .attr("target", "_blank")
          .attr("rel", "noreferrer")
          .children("© OpenStreetMap"),
      ),
      h.div.class("map-places").children(
        card.places.map((place, index) =>
          h.a
            .key(`place-${index}`)
            .class("map-place")
            .attr("href", placeLink(place))
            .attr("target", "_blank")
            .attr("rel", "noreferrer")
            .children(
              many
                ? h.span.class("map-number").children(String(index + 1))
                : h.span.class("map-number").children(icon(h, "mapPin", 13, 2)),
              h.span
                .class("map-place-text")
                .children(
                  h.span.class("map-place-name").children(place.name),
                  place.detail === ""
                    ? null
                    : h.span.class("map-place-detail").children(place.detail),
                ),
              icon(h, "external", 13, 2),
            ),
        ),
      ),
    );
};

/** One card, by its kind. With `live` it shows the time of its facts and a refresh button. */
export const cardView = <Msg>(h: Html.H<Msg>, card: Card, live: Live<Msg> | null = null) =>
  Card.match(card, {
    Weather: (value) => weatherView(h, value, live),
    Scores: (value) => scoresView(h, value, live),
    Map: (value) => mapView(h, value),
  });
