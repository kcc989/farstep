import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/**
 * Cards: fixed visual blocks an answer can carry, such as a forecast, a
 * scoreboard or a map. An agent asks for one with a tool of the built-in
 * `cards` MCP server. The server reads the facts from a live source, so a card
 * never shows numbers a model made up. The tool's output is text for the model
 * plus one `Card: {json}` line, and every client draws the card from that line,
 * in every run mode. A client that does not know a card shows the tool step.
 */

/** The built-in MCP server that makes cards. */
export const CARDS_SERVER = "cards";

/** One day of a forecast. `code` is a WMO weather code. */
export const WeatherDay = Schema.Struct({
  /** Local date, YYYY-MM-DD. */
  date: Schema.String,
  high: Schema.Number,
  low: Schema.Number,
  code: Schema.Number,
  /** Chance of rain or snow in percent, or null when the source has none. */
  wet: Schema.NullOr(Schema.Number),
});

export type WeatherDay = typeof WeatherDay.Type;

export const Side = Schema.Struct({
  name: Schema.String,
  /** A short name for narrow screens, such as "BOS". */
  short: Schema.String,
  /** The score as the source prints it, or "" before the start. */
  score: Schema.String,
  logo: Schema.NullOr(Schema.String),
  winner: Schema.Boolean,
  /** The season record, such as "21-7", or "". */
  record: Schema.String,
});

export type Side = typeof Side.Type;

export const Game = Schema.Struct({
  id: Schema.String,
  state: Schema.Literals(["before", "live", "final"]),
  /** What the source says about the clock: "Final", "Q3 4:12", "7:30 PM ET". */
  detail: Schema.String,
  /** The start as an ISO time. */
  start: Schema.String,
  away: Side,
  home: Side,
  link: Schema.NullOr(Schema.String),
  /** A live game's state of play, such as "NE ball, 1st & Goal at KC 9". */
  situation: Schema.optionalKey(Schema.String),
});

export type Game = typeof Game.Type;

export const Place = Schema.Struct({
  name: Schema.String,
  /** The address line, or "". */
  detail: Schema.String,
  lat: Schema.Number,
  lon: Schema.Number,
});

export type Place = typeof Place.Type;

export const Card = Schema.TaggedUnion({
  Weather: {
    place: Schema.String,
    unit: Schema.Literals(["F", "C"]),
    now: Schema.Struct({
      temp: Schema.Number,
      feels: Schema.Number,
      code: Schema.Number,
      day: Schema.Boolean,
    }),
    days: Schema.Array(WeatherDay),
    source: Schema.String,
  },
  Scores: {
    league: Schema.String,
    /** The day the games are on, YYYY-MM-DD. */
    date: Schema.String,
    games: Schema.Array(Game),
    source: Schema.String,
  },
  Map: {
    title: Schema.String,
    places: Schema.Array(Place),
    source: Schema.String,
  },
});

export type Card = typeof Card.Type;

const PREFIX = "Card: ";

const decodeCard = Schema.decodeUnknownOption(Schema.fromJsonString(Card));

const encodeCard = Schema.encodeSync(Schema.fromJsonString(Card));

/** A card tool's output: the facts as text for the model, then the card for the clients. */
export const formatCard = (card: Card, facts: string) =>
  [
    facts.trim(),
    `${PREFIX}${encodeCard(card)}`,
    "A card with these facts may show above your answer, but not on every device. Begin your answer with the direct answer to the question, with its numbers (the score and the clock, the temperature, the address). Then add what matters. Do not copy the whole card as a list or a table.",
  ].join("\n\n");

/** The card in a tool's output, if it holds one. */
export const cardOf = (output: string): Option.Option<Card> => {
  // The start of its line. An output can be long, so it is not split into all of its lines.
  const start = output.startsWith(PREFIX) ? 0 : output.indexOf(`\n${PREFIX}`) + 1;

  if (start === 0 && !output.startsWith(PREFIX)) return Option.none();

  const end = output.indexOf("\n", start);

  return decodeCard(output.slice(start + PREFIX.length, end === -1 ? undefined : end));
};

/** Whether a tool call (in any run mode's naming) asks the cards server. */
export const isCardTool = (name: string) => {
  // Claude Code says `mcp__cards__weather`, Mode A says `cards__weather`.
  return name.split("__").at(-2) === CARDS_SERVER;
};

/* ---------- Refresh ---------- */

/**
 * What `RefreshCard` needs to read a card's facts again, from the input of the tool
 * call that made it. A scoreboard stays on its own day. A map has none: places stay.
 */
export const refreshOf = (card: Card, input: string) =>
  Card.match(card, {
    Weather: () => Option.some({ tool: "weather" as const, input }),
    Scores: (value) => Option.some({ tool: "scores" as const, input, date: value.date }),
    Map: () => Option.none(),
  });

const MINUTE = 60_000;

/**
 * How often an open card reads its facts again by itself, in milliseconds: a live
 * game every 30 seconds, a game still to start every 5 minutes, a forecast every 30
 * minutes. Null when the facts do not change: finished games, a map.
 */
export const paceOf = (card: Card): number | null =>
  Card.match(card, {
    Weather: () => 30 * MINUTE,
    Scores: (value) => {
      if (value.games.some((game) => game.state === "live")) return MINUTE / 2;

      return value.games.some((game) => game.state === "before") ? 5 * MINUTE : null;
    },
    Map: () => null,
  });

/** Whether a card read at `at` is due for its own refresh at `now`. */
export const isDue = (card: Card, at: number, now: number) => {
  const pace = paceOf(card);

  // A little early counts: the clock that asks ticks at the same pace.
  return pace !== null && now - at >= pace * 0.8;
};

/* ---------- Weather codes ---------- */

export type Sky = "clear" | "partly" | "cloudy" | "fog" | "rain" | "snow" | "storm";

/** The WMO code as one of the skies a card can draw. */
export const skyOf = (code: number): Sky => {
  if (code <= 1) return "clear";

  if (code === 2) return "partly";

  if (code === 3) return "cloudy";

  if (code === 45 || code === 48) return "fog";

  if ((code >= 71 && code <= 77) || code === 85 || code === 86) return "snow";

  if (code >= 95) return "storm";

  return "rain";
};

const LABELS: ReadonlyMap<number, string> = new Map([
  [0, "Clear"],
  [1, "Mostly clear"],
  [2, "Partly cloudy"],
  [3, "Cloudy"],
  [45, "Fog"],
  [48, "Freezing fog"],
  [51, "Light drizzle"],
  [53, "Drizzle"],
  [55, "Heavy drizzle"],
  [56, "Freezing drizzle"],
  [57, "Freezing drizzle"],
  [61, "Light rain"],
  [63, "Rain"],
  [65, "Heavy rain"],
  [66, "Freezing rain"],
  [67, "Freezing rain"],
  [71, "Light snow"],
  [73, "Snow"],
  [75, "Heavy snow"],
  [77, "Snow grains"],
  [80, "Light showers"],
  [81, "Showers"],
  [82, "Heavy showers"],
  [85, "Snow showers"],
  [86, "Heavy snow showers"],
  [95, "Thunderstorm"],
  [96, "Thunderstorm with hail"],
  [99, "Thunderstorm with hail"],
]);

/** The WMO code in words. */
export const skyLabel = (code: number) => LABELS.get(code) ?? "Unsettled";

/* ---------- Map geometry ---------- */

/** The side of one map tile in CSS pixels. */
export const TILE = 256;

/** A point in Web Mercator pixels at a zoom level, as tile servers count them. */
export const mercator = (lat: number, lon: number, zoom: number) => {
  const scale = TILE * 2 ** zoom;
  const clamped = Math.max(-85.05, Math.min(85.05, lat));
  const sin = Math.sin((clamped * Math.PI) / 180);

  return {
    x: ((lon + 180) / 360) * scale,
    y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * scale,
  };
};

/**
 * The center and zoom that show every place inside a box of `width` by `height`
 * pixels. One place gets a street-level view.
 */
export const mapFrame = (places: ReadonlyArray<Place>, width: number, height: number) => {
  const lats = places.map((place) => place.lat);
  const lons = places.map((place) => place.lon);
  const lat = (Math.min(...lats) + Math.max(...lats)) / 2;
  const lon = (Math.min(...lons) + Math.max(...lons)) / 2;

  if (places.length <= 1) return { lat, lon, zoom: 14 };

  const fits = (zoom: number) => {
    const a = mercator(Math.max(...lats), Math.min(...lons), zoom);
    const b = mercator(Math.min(...lats), Math.max(...lons), zoom);

    return b.x - a.x <= width && b.y - a.y <= height;
  };

  const zoom = [16, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2].find(fits) ?? 1;

  return { lat, lon, zoom };
};
