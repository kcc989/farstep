import { cardOf, isCardTool, mapFrame } from "@farstep/contract/Card";
import * as Option from "effect/Option";
import { describe, expect, it } from "vitest";
import { type Scoreboard, scoresCard, standingsText, weatherCard } from "./Cards.ts";

const side = (name: string, abbreviation: string, score: string, homeAway: string) => ({
  homeAway,
  score,
  winner: score === "118",
  team: { displayName: name, abbreviation },
});

const board: Scoreboard = {
  leagues: [{ name: "NBA" }],
  day: { date: "2026-12-21" },
  events: [
    {
      id: "1",
      date: "2026-12-22T00:30Z",
      status: { type: { state: "post", shortDetail: "Final" } },
      competitions: [
        {
          competitors: [
            side("New York Knicks", "NY", "109", "home"),
            side("Boston Celtics", "BOS", "118", "away"),
          ],
        },
      ],
    },
    {
      id: "2",
      date: "2026-12-22T03:00Z",
      status: { type: { state: "pre", shortDetail: "10:00 PM ET" } },
      competitions: [
        {
          competitors: [
            side("Los Angeles Lakers", "LAL", "0", "home"),
            side("Golden State Warriors", "GS", "0", "away"),
          ],
        },
      ],
    },
  ],
};

describe("cards", () => {
  it("puts a card the clients can read in a tool's output", () => {
    const output = weatherCard("Boston, MA", "F", {
      current: {
        temperature_2m: 40.3,
        apparent_temperature: 33.8,
        weather_code: 2,
        is_day: 1,
        wind_speed_10m: 11,
        relative_humidity_2m: 58,
      },
      daily: {
        time: ["2026-12-21", "2026-12-22"],
        weather_code: [1, null],
        temperature_2m_max: [47.4, null],
        temperature_2m_min: [33.1, 30],
      },
    });

    expect(output).toContain("2026-12-21: high 47°, low 33°, mostly clear.");
    expect(Option.getOrNull(cardOf(output))).toMatchObject({
      place: "Boston, MA",
      now: { temp: 40, day: true },
      days: [{ date: "2026-12-21", high: 47, low: 33, code: 1, wet: null }],
    });
    expect(Option.isNone(cardOf("Card: not json"))).toBe(true);
    expect(isCardTool("mcp__cards__weather") && isCardTool("cards__map")).toBe(true);
    expect(isCardTool("mcp__memory__memory_view")).toBe(false);
  });

  it("keeps one team's game, and shows no card when that team does not play", () => {
    const one = Option.getOrNull(cardOf(scoresCard("nba", board, "celtics", "")));

    expect(one).toMatchObject({
      date: "2026-12-21",
      games: [{ state: "final", away: { short: "BOS", score: "118", winner: true } }],
    });

    const all = Option.getOrNull(cardOf(scoresCard("nba", board, "", "")));

    expect(all).toMatchObject({ games: [{}, { state: "before", home: { score: "" } }] });

    const none = scoresCard("nba", board, "Bulls", "");

    expect(Option.isNone(cardOf(none))).toBe(true);
    expect(none).toContain('No NBA team named "Bulls"');
  });

  it("says who has the ball in a live game, and counts the day in US Eastern time", () => {
    const live: Scoreboard = {
      events: [
        {
          id: "3",
          date: "2026-12-22T01:15Z",
          status: { type: { state: "in", shortDetail: "0:59 - 4th" } },
          competitions: [
            {
              competitors: [
                {
                  ...side("Kansas City Chiefs", "KC", "20", "home"),
                  team: { id: "12", displayName: "Kansas City Chiefs", abbreviation: "KC" },
                },
                {
                  ...side("New England Patriots", "NE", "16", "away"),
                  team: { id: "17", displayName: "New England Patriots", abbreviation: "NE" },
                },
              ],
              situation: {
                possession: "17",
                downDistanceText: "1st & Goal at KC 9",
                lastPlay: { text: "Pass complete for 12 yards." },
                homeTimeouts: 1,
                awayTimeouts: 0,
              },
            },
          ],
        },
      ],
    };

    const output = scoresCard("nfl", live, "patriots", "");

    expect(output).toContain("NFL games on 2026-12-21:");
    expect(output).toContain(
      "New England Patriots 16, Kansas City Chiefs 20: 0:59 - 4th. NE ball, 1st & Goal at KC 9. Last play: Pass complete for 12 yards. Timeouts left: NE 0, KC 1.",
    );
    expect(Option.getOrNull(cardOf(output))).toMatchObject({
      games: [{ situation: "NE ball, 1st & Goal at KC 9" }],
    });
  });

  it("puts standings in order, and asks for a group when a league is too large", () => {
    const row = (team: string, playoffseed: string, total: string) => ({
      team: { displayName: team },
      stats: Object.entries({ playoffseed, total }).map(([type, displayValue]) => ({
        type,
        displayValue,
      })),
    });

    const group = (name: string, size: number) => ({
      name,
      standings: {
        entries: Array.from({ length: size }, (_, index) =>
          row(`${name} ${size - index}`, String(size - index), `${index}-0`),
        ),
      },
    });

    const small = { name: "League", children: [group("East", 2), group("West", 2)] };

    expect(standingsText("x", small, "west 1")).toBe(
      "League standings, read from ESPN just now.\n\nWest\n| # | Team | Record |\n|---|---|---|\n| 1 | West 1 | 1-0 |\n| 2 | West 2 | 0-0 |",
    );

    const large = { name: "College", children: [group("East", 40), group("West", 40)] };

    expect(standingsText("x", large, "")).toContain("one of East, West");
    expect(standingsText("x", large, "east")).toContain("| 40 | East 40 |");
  });

  it("frames a map so that every place is in view", () => {
    expect(mapFrame([{ name: "a", detail: "", lat: 42.35, lon: -71.06 }], 300, 150).zoom).toBe(14);

    const far = mapFrame(
      [
        { name: "Boston", detail: "", lat: 42.36, lon: -71.06 },
        { name: "New York", detail: "", lat: 40.71, lon: -74.01 },
      ],
      300,
      150,
    );

    expect(far.zoom).toBe(6);
  });
});
