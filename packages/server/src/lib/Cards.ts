import { Card, CARDS_SERVER, type Game, formatCard, skyLabel } from "@farstep/contract/Card";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { Body, Request, ToolCall } from "./MemoryMcp.ts";

/**
 * The built-in `cards` MCP server: tools that answer with a card (see the
 * contract's Card.ts). Each tool reads a public source that needs no key:
 * Open-Meteo for weather, ESPN for games and standings, OpenStreetMap for
 * places. Standings are text with no card. To add a card: add its case to the contract's Card, a tool here, and
 * a view in each client.
 */

/** When to ask for a card. One section of the system prompt, for every role. */
export const CARD_GUIDE = `# Cards
This is only about your own answer to a question on the weather, a game or a place. It changes nothing about how you route work.
The tools of the "${CARDS_SERVER}" MCP server put a card above your answer (a forecast, a scoreboard, a map) and give you the same facts as text, from a live source. Use one when the owner asks for what it shows, in place of a web search, and not for a passing mention. Your text must be a full answer without the card, because some devices do not draw it: begin with the direct answer and its numbers (the score, the temperature, the address), then say what it means for the owner's question. Do not copy the whole card as a list or a table. When no card fits and the owner must see something to understand it (a chart, a comparison, a timeline), make an artifact. For all other answers, use text.`;

class CardError extends Schema.TaggedError<CardError>()("CardError", {
  message: Schema.String,
}) {}

const AGENT = "Farstep (https://github.com/kcc989/farstep)";

/** GET a JSON document from a public source and decode it. */
const getJson = <A>(schema: Schema.Codec<A, unknown>, url: string, what: string) =>
  Effect.tryPromise({
    try: async () => {
      const response = await fetch(url, {
        headers: { accept: "application/json", "user-agent": AGENT },
        signal: AbortSignal.timeout(10_000),
      });

      if (!response.ok) throw new Error(`HTTP ${response.status}`);

      return await response.text();
    },
    catch: (cause) => new CardError({ message: `${what} did not answer: ${String(cause)}` }),
  }).pipe(
    Effect.flatMap((text) =>
      Option.match(Schema.decodeUnknownOption(Schema.fromJsonString(schema))(text), {
        onNone: () =>
          Effect.fail(new CardError({ message: `${what} sent an answer we can't read.` })),
        onSome: (value) => Effect.succeed(value),
      }),
    ),
  );

/* ---------- Weather (Open-Meteo) ---------- */

const GeoHit = Schema.Struct({
  name: Schema.String,
  latitude: Schema.Number,
  longitude: Schema.Number,
  country: Schema.optional(Schema.String),
  country_code: Schema.optional(Schema.String),
  admin1: Schema.optional(Schema.String),
});

const GeoAnswer = Schema.Struct({ results: Schema.optional(Schema.Array(GeoHit)) });

const NullableNumbers = Schema.Array(Schema.NullOr(Schema.Number));

const Forecast = Schema.Struct({
  current: Schema.Struct({
    temperature_2m: Schema.Number,
    apparent_temperature: Schema.Number,
    weather_code: Schema.Number,
    is_day: Schema.Number,
    wind_speed_10m: Schema.Number,
    relative_humidity_2m: Schema.Number,
  }),
  daily: Schema.Struct({
    time: Schema.Array(Schema.String),
    weather_code: NullableNumbers,
    temperature_2m_max: NullableNumbers,
    temperature_2m_min: NullableNumbers,
    precipitation_probability_max: Schema.optional(NullableNumbers),
    precipitation_sum: Schema.optional(NullableNumbers),
  }),
});

export type Forecast = typeof Forecast.Type;

/** The countries that read weather in Fahrenheit. */
const FAHRENHEIT = new Set(["US", "BS", "BZ", "KY", "PW", "FM", "MH", "LR", "PR", "GU", "VI"]);

const US_STATES: ReadonlyMap<string, string> = new Map(
  "Alabama AL,Alaska AK,Arizona AZ,Arkansas AR,California CA,Colorado CO,Connecticut CT,Delaware DE,District of Columbia DC,Florida FL,Georgia GA,Hawaii HI,Idaho ID,Illinois IL,Indiana IN,Iowa IA,Kansas KS,Kentucky KY,Louisiana LA,Maine ME,Maryland MD,Massachusetts MA,Michigan MI,Minnesota MN,Mississippi MS,Missouri MO,Montana MT,Nebraska NE,Nevada NV,New Hampshire NH,New Jersey NJ,New Mexico NM,New York NY,North Carolina NC,North Dakota ND,Ohio OH,Oklahoma OK,Oregon OR,Pennsylvania PA,Rhode Island RI,South Carolina SC,South Dakota SD,Tennessee TN,Texas TX,Utah UT,Vermont VT,Virginia VA,Washington WA,West Virginia WV,Wisconsin WI,Wyoming WY"
    .split(",")
    .map((pair) => [pair.slice(0, -3), pair.slice(-2)]),
);

/** "Boston, MA" or "Lyon, France". */
const placeName = (hit: typeof GeoHit.Type) => {
  const state = hit.country_code === "US" ? US_STATES.get(hit.admin1 ?? "") : undefined;
  const region = state ?? hit.country ?? "";

  return region === "" || region === hit.name ? hit.name : `${hit.name}, ${region}`;
};

/** The forecast as a card and as text. Days with no reading are left out. */
export const weatherCard = (place: string, unit: "F" | "C", forecast: Forecast) => {
  const { current, daily } = forecast;

  const days = daily.time.flatMap((date, index) => {
    const high = daily.temperature_2m_max[index];
    const low = daily.temperature_2m_min[index];

    if (high == null || low == null) return [];

    return [
      {
        date,
        high: Math.round(high),
        low: Math.round(low),
        code: daily.weather_code[index] ?? 3,
        wet: daily.precipitation_probability_max?.[index] ?? null,
        amount: daily.precipitation_sum?.[index] ?? null,
      },
    ];
  });

  const card = Card.cases.Weather.make({
    place,
    unit,
    now: {
      temp: Math.round(current.temperature_2m),
      feels: Math.round(current.apparent_temperature),
      code: current.weather_code,
      day: current.is_day === 1,
    },
    days: days.map(({ amount: _amount, ...day }) => day),
    source: "Open-Meteo",
  });

  const speed = unit === "F" ? "mph" : "km/h";
  const depth = unit === "F" ? "in" : "mm";

  const facts = [
    `Weather for ${place} (°${unit}).`,
    `Now: ${card.now.temp}°, feels like ${card.now.feels}°, ${skyLabel(current.weather_code).toLowerCase()}, wind ${Math.round(current.wind_speed_10m)} ${speed}, humidity ${current.relative_humidity_2m}%.`,
    ...days.map(
      (day) =>
        `${day.date}: high ${day.high}°, low ${day.low}°, ${skyLabel(day.code).toLowerCase()}${day.wet === null ? "" : `, ${day.wet}% chance of rain or snow`}${day.amount === null || day.amount === 0 ? "" : ` (${day.amount} ${depth})`}.`,
    ),
  ].join("\n");

  return formatCard(card, facts);
};

const WeatherInput = Schema.Struct({
  location: Schema.String,
  days: Schema.optional(Schema.Number),
  unit: Schema.optional(Schema.Literals(["fahrenheit", "celsius"])),
});

const weather = (input: typeof WeatherInput.Type) =>
  Effect.gen(function* () {
    // The geocoder knows city names, not "Boston, MA": the first part finds it, the rest picks.
    const [name = "", ...rest] = input.location.split(",").map((part) => part.trim());
    const hint = rest.join(" ").toLowerCase();

    const found = yield* getJson(
      GeoAnswer,
      `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(name)}&count=10&language=en&format=json`,
      "The place search",
    );

    const hits = found.results ?? [];

    const hit =
      hits.find(
        (item) =>
          hint !== "" &&
          [item.admin1, item.country, item.country_code, US_STATES.get(item.admin1 ?? "")].some(
            (part) => part !== undefined && part.toLowerCase() === hint,
          ),
      ) ?? hits[0];

    if (hit === undefined)
      return yield* new CardError({
        message: `No place named "${input.location}" was found. Try the city's name alone.`,
      });

    const unit =
      input.unit === undefined
        ? FAHRENHEIT.has(hit.country_code ?? "")
          ? "F"
          : "C"
        : input.unit === "fahrenheit"
          ? "F"
          : "C";

    const count = Math.max(1, Math.min(14, Math.round(input.days ?? 7)));

    const forecast = yield* getJson(
      Forecast,
      `https://api.open-meteo.com/v1/forecast?latitude=${hit.latitude}&longitude=${hit.longitude}&current=temperature_2m,apparent_temperature,weather_code,is_day,wind_speed_10m,relative_humidity_2m&daily=weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum&timezone=auto&forecast_days=${count}${unit === "F" ? "&temperature_unit=fahrenheit&wind_speed_unit=mph&precipitation_unit=inch" : ""}`,
      "The weather source",
    );

    return weatherCard(placeName(hit), unit, forecast);
  });

/* ---------- Scores (ESPN scoreboard) ---------- */

/** The leagues that the scores and standings tools know, as their path at ESPN. */
export const LEAGUES: ReadonlyMap<string, string> = new Map([
  ["nfl", "football/nfl"],
  ["nba", "basketball/nba"],
  ["wnba", "basketball/wnba"],
  ["mlb", "baseball/mlb"],
  ["nhl", "hockey/nhl"],
  ["mls", "soccer/usa.1"],
  ["nwsl", "soccer/usa.nwsl"],
  ["college-football", "football/college-football"],
  ["mens-college-basketball", "basketball/mens-college-basketball"],
  ["womens-college-basketball", "basketball/womens-college-basketball"],
  ["premier-league", "soccer/eng.1"],
  ["la-liga", "soccer/esp.1"],
  ["bundesliga", "soccer/ger.1"],
  ["serie-a", "soccer/ita.1"],
  ["ligue-1", "soccer/fra.1"],
  ["champions-league", "soccer/uefa.champions"],
]);

const Competitor = Schema.Struct({
  homeAway: Schema.optional(Schema.String),
  score: Schema.optional(Schema.String),
  winner: Schema.optional(Schema.Boolean),
  team: Schema.Struct({
    id: Schema.optional(Schema.String),
    displayName: Schema.optional(Schema.String),
    shortDisplayName: Schema.optional(Schema.String),
    abbreviation: Schema.optional(Schema.String),
    logo: Schema.optional(Schema.String),
  }),
  records: Schema.optional(
    Schema.Array(Schema.Struct({ summary: Schema.optional(Schema.String) })),
  ),
});

const Scoreboard = Schema.Struct({
  leagues: Schema.optional(
    Schema.Array(
      Schema.Struct({
        name: Schema.optional(Schema.String),
        abbreviation: Schema.optional(Schema.String),
      }),
    ),
  ),
  day: Schema.optional(Schema.Struct({ date: Schema.optional(Schema.String) })),
  events: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      date: Schema.String,
      links: Schema.optional(Schema.Array(Schema.Struct({ href: Schema.optional(Schema.String) }))),
      status: Schema.Struct({
        type: Schema.Struct({
          state: Schema.optional(Schema.String),
          shortDetail: Schema.optional(Schema.String),
          detail: Schema.optional(Schema.String),
        }),
      }),
      competitions: Schema.Array(
        Schema.Struct({
          competitors: Schema.Array(Competitor),
          /** Live games only: who has the ball, the down, the last play. */
          situation: Schema.optional(
            Schema.Struct({
              possession: Schema.optional(Schema.String),
              downDistanceText: Schema.optional(Schema.String),
              lastPlay: Schema.optional(Schema.Struct({ text: Schema.optional(Schema.String) })),
              homeTimeouts: Schema.optional(Schema.Number),
              awayTimeouts: Schema.optional(Schema.Number),
            }),
          ),
        }),
      ),
    }),
  ),
});

export type Scoreboard = typeof Scoreboard.Type;

const sideOf = (competitor: typeof Competitor.Type, started: boolean) => {
  const name = competitor.team.displayName ?? competitor.team.shortDisplayName ?? "Team";

  return {
    name,
    short: competitor.team.abbreviation ?? competitor.team.shortDisplayName ?? name,
    score: started ? (competitor.score ?? "") : "",
    logo: competitor.team.logo?.startsWith("https://") === true ? competitor.team.logo : null,
    winner: competitor.winner === true,
    record: competitor.records?.[0]?.summary ?? "",
  };
};

const stateOf = (raw: string | undefined): Game["state"] => {
  if (raw === "post") return "final";

  return raw === "in" ? "live" : "before";
};

/** A game for the card, and `more`: facts for the model that the card does not draw. */
type Played = Omit<Game, "situation"> & {
  readonly situation: string;
  readonly more: ReadonlyArray<string>;
};

const gamesOf = (board: Scoreboard): ReadonlyArray<Played> =>
  board.events.flatMap((event) => {
    const competitors = event.competitions[0]?.competitors ?? [];
    const home = competitors.find((item) => item.homeAway === "home") ?? competitors[1];
    const away = competitors.find((item) => item.homeAway === "away") ?? competitors[0];

    if (home === undefined || away === undefined || home === away) return [];

    const state = stateOf(event.status.type.state);
    const play = state === "live" ? event.competitions[0]?.situation : undefined;

    const holder =
      play?.possession === undefined
        ? undefined
        : [home, away].find((item) => item.team.id === play.possession)?.team;

    const situation = [
      holder === undefined ? "" : `${holder.abbreviation ?? holder.displayName ?? ""} ball`,
      play?.downDistanceText ?? "",
    ]
      .filter((part) => part.trim() !== "")
      .join(", ");

    const more = [
      play?.lastPlay?.text === undefined ? "" : `Last play: ${play.lastPlay.text}`,
      play?.homeTimeouts === undefined || play.awayTimeouts === undefined
        ? ""
        : `Timeouts left: ${away.team.abbreviation ?? "away"} ${play.awayTimeouts}, ${home.team.abbreviation ?? "home"} ${play.homeTimeouts}`,
    ].filter((part) => part !== "");

    return [
      {
        more,
        id: event.id,
        state,
        detail: event.status.type.shortDetail ?? event.status.type.detail ?? "",
        start: event.date,
        away: sideOf(away, state !== "before"),
        home: sideOf(home, state !== "before"),
        link: event.links?.find((link) => link.href?.startsWith("https://") === true)?.href ?? null,
        situation,
      },
    ];
  });

const MAX_GAMES = 16;

const gameLine = (game: Played) =>
  game.state === "before"
    ? `${game.away.name} at ${game.home.name}: ${game.detail} (starts ${game.start}).`
    : [
        `${game.away.name} ${game.away.score}, ${game.home.name} ${game.home.score}: ${game.detail}.`,
        game.situation === "" ? "" : `${game.situation}.`,
        ...game.more.map((fact) => `${fact.replace(/\.$/, "")}.`),
      ]
        .filter((part) => part !== "")
        .join(" ");

/** The day of a start time where the leagues play: US Eastern time, as the source counts days. */
const dayOf = (start: string) => {
  const at = new Date(start);

  return Number.isNaN(at.getTime())
    ? ""
    : new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(at);
};

/** One day's games as a card and as text; `team` keeps only that team's games. */
export const scoresCard = (league: string, board: Scoreboard, team: string, date: string) => {
  const all = gamesOf(board);
  const wanted = team.trim().toLowerCase();

  const games = (
    wanted === ""
      ? all
      : all.filter((game) =>
          [game.home, game.away].some(
            (side) =>
              side.name.toLowerCase().includes(wanted) || side.short.toLowerCase() === wanted,
          ),
        )
  ).slice(0, MAX_GAMES);

  const name = board.leagues?.[0]?.abbreviation ?? board.leagues?.[0]?.name ?? league.toUpperCase();
  const day = date !== "" ? date : (board.day?.date ?? dayOf(all[0]?.start ?? ""));

  if (games.length === 0)
    return all.length === 0
      ? `${name} has no games on ${day === "" ? "that day" : day}. Call scores again with another date (YYYY-MM-DD) to see the day before or the next day.`
      : `No ${name} team named "${team}" plays on ${day}. The games that day:\n${all.map(gameLine).join("\n")}\nCall scores again with another date (YYYY-MM-DD) to find that team's game.`;

  return formatCard(
    Card.cases.Scores.make({
      league: name,
      date: day,
      games: games.map(({ more: _more, situation, ...game }) =>
        situation === "" ? game : { ...game, situation },
      ),
      source: "ESPN",
    }),
    `${name} games on ${day}:\n${games.map(gameLine).join("\n")}`,
  );
};

const ScoresInput = Schema.Struct({
  league: Schema.String,
  team: Schema.optional(Schema.String),
  date: Schema.optional(Schema.String),
});

const leaguePath = (league: string) => {
  const path = LEAGUES.get(league.trim().toLowerCase());

  return path === undefined
    ? Effect.fail(
        new CardError({
          message: `No league "${league}". The leagues are: ${[...LEAGUES.keys()].join(", ")}. For another league, search the web.`,
        }),
      )
    : Effect.succeed(path);
};

const scores = (input: typeof ScoresInput.Type) =>
  Effect.gen(function* () {
    const path = yield* leaguePath(input.league);

    const date = /^\d{4}-\d{2}-\d{2}$/.test(input.date ?? "") ? (input.date ?? "") : "";

    const board = yield* getJson(
      Scoreboard,
      `https://site.api.espn.com/apis/site/v2/sports/${path}/scoreboard${date === "" ? "" : `?dates=${date.replaceAll("-", "")}`}`,
      "The scores source",
    );

    return scoresCard(input.league, board, input.team ?? "", date);
  });

/* ---------- Standings (ESPN) ---------- */

const Table = Schema.Struct({
  seasonDisplayName: Schema.optional(Schema.String),
  entries: Schema.optional(
    Schema.Array(
      Schema.Struct({
        team: Schema.Struct({ displayName: Schema.optional(Schema.String) }),
        stats: Schema.optional(
          Schema.Array(
            Schema.Struct({
              type: Schema.optional(Schema.String),
              displayValue: Schema.optional(Schema.String),
            }),
          ),
        ),
      }),
    ),
  ),
});

const Standings = Schema.Struct({
  name: Schema.optional(Schema.String),
  children: Schema.optional(
    Schema.Array(
      Schema.Struct({
        name: Schema.optional(Schema.String),
        standings: Schema.optional(Table),
        /** The divisions of a conference that has them. */
        children: Schema.optional(
          Schema.Array(
            Schema.Struct({
              name: Schema.optional(Schema.String),
              standings: Schema.optional(Table),
            }),
          ),
        ),
      }),
    ),
  ),
});

export type Standings = typeof Standings.Type;

/** ESPN's fields and their column titles. Soccer tables count points, the others wins. */
const SOCCER_COLUMNS = [
  ["gamesplayed", "Played"],
  ["wins", "W"],
  ["ties", "D"],
  ["losses", "L"],
  ["pointdifferential", "GD"],
  ["points", "Pts"],
] as const;

const COLUMNS = [
  ["total", "Record"],
  ["winpercent", "Pct"],
  ["gamesbehind", "GB"],
  ["home", "Home"],
  ["road", "Away"],
  ["lasttengames", "Last 10"],
  ["streak", "Streak"],
] as const;

/** More rows than this are too many for one answer: the agent names a group first. */
const MAX_ROWS = 60;

/** A league's tables as text, best team first; `only` keeps the groups or teams that it names. */
export const standingsText = (league: string, found: Standings, only: string) => {
  const groups = (found.children ?? [])
    .flatMap((group) => [group, ...(group.children ?? [])])
    .flatMap(({ name, standings }) => {
      const rows = (standings?.entries ?? []).map(({ team, stats }) => ({
        team: team.displayName ?? "Team",
        stats: new Map((stats ?? []).map((stat) => [stat.type ?? "", stat.displayValue ?? ""])),
      }));

      if (rows.length === 0) return [];

      const soccer = rows.some((row) => row.stats.has("rank"));

      const place = (row: (typeof rows)[number]) =>
        Number(row.stats.get(soccer ? "rank" : "playoffseed") || Number.POSITIVE_INFINITY);

      return [
        {
          name: name ?? league,
          season: standings?.seasonDisplayName ?? "",
          columns: (soccer ? SOCCER_COLUMNS : COLUMNS).filter(([key]) =>
            rows.some((row) => (row.stats.get(key) ?? "") !== ""),
          ),
          rows: rows.toSorted((a, b) => place(a) - place(b)),
        },
      ];
    });

  const title = found.name ?? league;
  const names = groups.map((group) => group.name).join(", ");
  const wanted = only.trim().toLowerCase();

  const kept = groups.filter(
    (group) =>
      wanted === "" ||
      group.name.toLowerCase().includes(wanted) ||
      group.rows.some((row) => row.team.toLowerCase().includes(wanted)),
  );

  if (groups.length === 0) return `${title} has no standings now.`;

  if (kept.length === 0) return `Nothing in ${title} is named "${only}". Its groups: ${names}.`;

  if (kept.reduce((sum, group) => sum + group.rows.length, 0) > MAX_ROWS)
    return `${title} is too large to show whole. Call standings again with \`only\`: a team, or one of ${names}.`;

  return [
    `${title} standings, read from ESPN just now.`,
    ...kept.map(({ name, season, columns, rows }) =>
      [
        `${name}${season === "" || season === name ? "" : ` (${season})`}`,
        `| # | Team | ${columns.map(([, label]) => label).join(" | ")} |`,
        `|${"---|".repeat(columns.length + 2)}`,
        ...rows.map(
          (row, index) =>
            `| ${index + 1} | ${row.team} | ${columns.map(([key]) => row.stats.get(key) ?? "").join(" | ")} |`,
        ),
      ].join("\n"),
    ),
  ].join("\n\n");
};

const StandingsInput = Schema.Struct({
  league: Schema.String,
  only: Schema.optional(Schema.String),
});

const standings = (input: typeof StandingsInput.Type) =>
  Effect.gen(function* () {
    const found = yield* getJson(
      Standings,
      `https://site.api.espn.com/apis/v2/sports/${yield* leaguePath(input.league)}/standings`,
      "The standings source",
    );

    return standingsText(input.league, found, input.only ?? "");
  });

/* ---------- Map (OpenStreetMap search) ---------- */

const MAX_PLACES = 6;

const Found = Schema.Array(
  Schema.Struct({
    lat: Schema.String,
    lon: Schema.String,
    name: Schema.optional(Schema.String),
    display_name: Schema.String,
  }),
);

const MapInput = Schema.Struct({
  places: Schema.Array(Schema.String),
  title: Schema.optional(Schema.String),
});

const map = (input: typeof MapInput.Type) =>
  Effect.gen(function* () {
    const queries = input.places.map((query) => query.trim()).filter((query) => query !== "");

    if (queries.length === 0)
      return yield* new CardError({ message: "Give at least one place to show." });

    // One at a time: the public search allows one request a second.
    const found = yield* Effect.forEach(queries.slice(0, MAX_PLACES), (query) =>
      getJson(
        Found,
        `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(query)}&format=jsonv2&limit=1`,
        "The place search",
      ).pipe(Effect.map((hits) => ({ query, hit: hits[0] }))),
    );

    const places = found.flatMap(({ query, hit }) => {
      if (hit === undefined) return [];

      const lat = Number(hit.lat);
      const lon = Number(hit.lon);

      if (!Number.isFinite(lat) || !Number.isFinite(lon)) return [];

      const [first = query, ...rest] = hit.display_name.split(", ");
      const name = hit.name === undefined || hit.name === "" ? first : hit.name;

      // "4, Jersey Street, Fenway" reads as "4 Jersey Street, Fenway".
      const detail = rest
        .slice(0, 4)
        .join(", ")
        .replace(/^(\d+\w?), /, "$1 ");

      return [{ name, detail, lat, lon }];
    });

    const missing = found.filter(({ hit }) => hit === undefined).map(({ query }) => query);

    if (places.length === 0)
      return yield* new CardError({
        message: `No place was found for: ${queries.join("; ")}. Use a full name or an address.`,
      });

    const facts = [
      ...places.map(
        (place) =>
          `${place.name}${place.detail === "" ? "" : `, ${place.detail}`} (${place.lat.toFixed(5)}, ${place.lon.toFixed(5)})`,
      ),
      ...(missing.length === 0 ? [] : [`Not found: ${missing.join("; ")}.`]),
    ].join("\n");

    return formatCard(
      Card.cases.Map.make({
        title: input.title?.trim() || (places.length === 1 ? (places[0]?.name ?? "Map") : "Map"),
        places,
        source: "OpenStreetMap",
      }),
      facts,
    );
  });

/* ---------- The MCP server ---------- */

interface PropertySchema {
  readonly type: "string" | "number" | "array";
  readonly description?: string;
  readonly enum?: ReadonlyArray<string>;
  readonly items?: { readonly type: "string" };
}

const tool = (
  name: string,
  description: string,
  properties: Readonly<Record<string, PropertySchema>>,
  required: ReadonlyArray<string>,
) => ({
  name,
  description,
  inputSchema: { type: "object", properties, required, additionalProperties: false },
  annotations: { readOnlyHint: true },
});

export const TOOLS = [
  tool(
    "weather",
    "Show a weather card for one place: the weather now and the forecast by day. Returns the same facts as text. Use it when the owner asks about the weather or the forecast.",
    {
      location: {
        type: "string",
        description: 'A city, with its state or country when the name is common: "Boston, MA".',
      },
      days: { type: "number", description: "Days of forecast, 1 to 14. Default 7." },
      unit: {
        type: "string",
        enum: ["fahrenheit", "celsius"],
        description: "Omit to use the unit of the place's country.",
      },
    },
    ["location"],
  ),
  tool(
    "scores",
    "Show a scoreboard card: the scores, live games and start times of one league on one day. Returns the same facts as text. Use it when the owner asks for a score, a result, or who plays.",
    {
      league: { type: "string", enum: [...LEAGUES.keys()] },
      team: {
        type: "string",
        description: 'Keep only this team\'s game: a name or a part of it, such as "Celtics".',
      },
      date: { type: "string", description: "The day as YYYY-MM-DD. Omit for today." },
    },
    ["league"],
  ),
  tool(
    "standings",
    "The current table of one league, by conference or group, from a live source. It has all that a question on standings, a team's record or its place needs, so no web search is needed. It shows no card: put the table in your answer.",
    {
      league: { type: "string", enum: [...LEAGUES.keys()] },
      only: {
        type: "string",
        description:
          'Keep only the group with this name or this team: "Eastern", "Celtics". A college league needs one.',
      },
    },
    ["league"],
  ),
  tool(
    "map",
    "Show a map card with a pin on each place. Returns each place's address and coordinates. Use it when the owner asks where something is, or to see places together.",
    {
      places: {
        type: "array",
        items: { type: "string" },
        description: `1 to ${MAX_PLACES} places, each a name with its city, or an address: "Fenway Park, Boston".`,
      },
      title: { type: "string", description: "A short title for the card." },
    },
    ["places"],
  ),
];

const invalid = (name: string) =>
  new CardError({ message: `The arguments of ${name} do not match its schema.` });

const run = (call: ToolCall) => {
  const input = call.arguments ?? {};

  if (call.name === "weather")
    return Option.match(Schema.decodeUnknownOption(WeatherInput)(input), {
      onNone: () => Effect.fail(invalid(call.name)),
      onSome: weather,
    });

  if (call.name === "scores")
    return Option.match(Schema.decodeUnknownOption(ScoresInput)(input), {
      onNone: () => Effect.fail(invalid(call.name)),
      onSome: scores,
    });

  if (call.name === "standings")
    return Option.match(Schema.decodeUnknownOption(StandingsInput)(input), {
      onNone: () => Effect.fail(invalid(call.name)),
      onSome: standings,
    });

  if (call.name === "map")
    return Option.match(Schema.decodeUnknownOption(MapInput)(input), {
      onNone: () => Effect.fail(invalid(call.name)),
      onSome: map,
    });

  return Effect.fail(new CardError({ message: `No tool named ${call.name}.` }));
};

/** Run one tool. A failure is text for the model, which then answers without the card. */
export const callTool = (call: ToolCall) =>
  run(call).pipe(
    Effect.map((text) => ({ text, isError: false })),
    Effect.catch((error) =>
      Effect.succeed({
        text: `${error.message} No card is shown: answer in text, from a web search if you need one.`,
        isError: true,
      }),
    ),
  );

const Arguments = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown));

/**
 * The output of a card's tool, run again with the arguments of the call that made the
 * card. `date` overrides the call's own, so an old scoreboard stays on its day.
 */
export const refresh = (name: string, input: string, date: string | undefined) =>
  Effect.gen(function* () {
    const given = Option.getOrElse(Schema.decodeUnknownOption(Arguments)(input), () => ({}));

    return yield* run({
      name,
      arguments: date === undefined ? given : { ...given, date },
    });
  });

const answer = (request: Request) =>
  Effect.gen(function* () {
    if (request.id === undefined) return null;

    const id = request.id;

    if (request.method === "initialize")
      return {
        jsonrpc: "2.0" as const,
        id,
        result: {
          protocolVersion: request.params?.protocolVersion ?? "2025-06-18",
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "farstep-cards", version: "1.0.0" },
          instructions:
            "Cards for weather, scores and maps. Each tool shows a card and returns its facts.",
        },
      };

    if (request.method === "ping") return { jsonrpc: "2.0" as const, id, result: {} };

    if (request.method === "tools/list")
      return { jsonrpc: "2.0" as const, id, result: { tools: TOOLS } };

    if (request.method === "tools/call") {
      const result = yield* callTool({
        name: request.params?.name ?? "",
        arguments: request.params?.arguments,
      });

      return {
        jsonrpc: "2.0" as const,
        id,
        result: { content: [{ type: "text", text: result.text }], isError: result.isError },
      };
    }

    return {
      jsonrpc: "2.0" as const,
      id,
      error: { code: -32601, message: `Method not found: ${request.method}` },
    };
  });

const isBatch = (body: Body): body is ReadonlyArray<Request> => Array.isArray(body);

/** Answer a parsed body. Null when nothing needs an answer. */
export const handle = (body: Body) =>
  Effect.gen(function* () {
    if (!isBatch(body)) return yield* answer(body);

    const answers = yield* Effect.forEach(body, answer);
    const out = answers.filter((item) => item !== null);

    return out.length === 0 ? null : out;
  });
