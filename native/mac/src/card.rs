//! Cards an answer can carry (`packages/contract/src/Card.ts`): a forecast, a scoreboard, a
//! map. A `cards` tool's output holds one `Card: {json}` line, and the card is drawn in
//! place of that tool step.

use serde::Deserialize;

use crate::generated::contract::{RefreshCardPayload, RefreshCardPayloadTool};

#[derive(Debug, Clone, Deserialize, PartialEq)]
pub struct WeatherNow {
    pub temp: f64,
    pub feels: f64,
    pub code: i64,
    pub day: bool,
}

#[derive(Debug, Clone, Deserialize, PartialEq)]
pub struct WeatherDay {
    pub date: String,
    pub high: f64,
    pub low: f64,
    pub code: i64,
    pub wet: Option<f64>,
}

#[derive(Debug, Clone, Deserialize, PartialEq)]
pub struct Side {
    pub name: String,
    pub short: String,
    pub score: String,
    pub logo: Option<String>,
    pub winner: bool,
    pub record: String,
}

#[derive(Debug, Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum GameState {
    Before,
    Live,
    Final,
}

#[derive(Debug, Clone, Deserialize, PartialEq)]
pub struct Game {
    pub id: String,
    pub state: GameState,
    pub detail: String,
    pub start: String,
    pub away: Side,
    pub home: Side,
    pub link: Option<String>,
    #[serde(default)]
    pub situation: Option<String>,
}

#[derive(Debug, Clone, Deserialize, PartialEq)]
pub struct Place {
    pub name: String,
    pub detail: String,
    pub lat: f64,
    pub lon: f64,
}

#[derive(Debug, Clone, Deserialize, PartialEq)]
#[serde(tag = "_tag")]
pub enum Card {
    Weather { place: String, unit: String, now: WeatherNow, days: Vec<WeatherDay>, source: String },
    Scores { league: String, date: String, games: Vec<Game>, source: String },
    Map { title: String, places: Vec<Place>, source: String },
}

const PREFIX: &str = "Card: ";

/// The card in a tool's output, if it holds one (`cardOf`).
pub fn card_of(output: &str) -> Option<Card> {
    let line = output.lines().find(|line| line.starts_with(PREFIX))?;
    serde_json::from_str(&line[PREFIX.len()..]).ok()
}

/// Whether a tool call asks the cards server: `mcp__cards__weather` or `cards__weather`.
pub fn is_card_tool(name: &str) -> bool {
    let parts: Vec<&str> = name.split("__").collect();
    parts.len() >= 2 && parts[parts.len() - 2] == "cards"
}

/// What `RefreshCard` needs to read a card's facts again (`refreshOf`). A scoreboard stays on
/// its own day. A map has none: places stay.
pub fn request_of(card: &Card, input: &str) -> Option<RefreshCardPayload> {
    let (tool, date) = match card {
        Card::Weather { .. } => (RefreshCardPayloadTool::Weather, None),
        Card::Scores { date, .. } => (RefreshCardPayloadTool::Scores, Some(Some(date.clone()))),
        Card::Map { .. } => return None,
    };
    Some(RefreshCardPayload { tool, input: input.to_owned(), date })
}

/// How often an open card reads its facts again by itself, in milliseconds (`paceOf`): a live
/// game every 30 seconds, a game still to start every 5 minutes, a forecast every 30 minutes.
pub fn pace_of(card: &Card) -> Option<f64> {
    const MINUTE: f64 = 60_000.0;
    match card {
        Card::Weather { .. } => Some(30.0 * MINUTE),
        Card::Scores { games, .. } if games.iter().any(|game| game.state == GameState::Live) => Some(MINUTE / 2.0),
        Card::Scores { games, .. } if games.iter().any(|game| game.state == GameState::Before) => Some(5.0 * MINUTE),
        _ => None,
    }
}

/// Whether a card read at `at` is due for its own refresh at `now` (`isDue`).
pub fn is_due(card: &Card, at: f64, now: f64) -> bool {
    pace_of(card).is_some_and(|pace| now - at >= pace * 0.8)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Sky {
    Clear,
    Partly,
    Cloudy,
    Fog,
    Rain,
    Snow,
    Storm,
}

/// The WMO weather code as one of the skies a card can draw (`skyOf`).
pub fn sky_of(code: i64) -> Sky {
    match code {
        ..=1 => Sky::Clear,
        2 => Sky::Partly,
        3 => Sky::Cloudy,
        45 | 48 => Sky::Fog,
        71..=77 | 85 | 86 => Sky::Snow,
        95.. => Sky::Storm,
        _ => Sky::Rain,
    }
}

/// The WMO code in words (`skyLabel`).
pub fn sky_label(code: i64) -> &'static str {
    match code {
        0 => "Clear",
        1 => "Mostly clear",
        2 => "Partly cloudy",
        3 => "Cloudy",
        45 => "Fog",
        48 => "Freezing fog",
        51 => "Light drizzle",
        53 => "Drizzle",
        55 => "Heavy drizzle",
        56 | 57 => "Freezing drizzle",
        61 => "Light rain",
        63 => "Rain",
        65 => "Heavy rain",
        66 | 67 => "Freezing rain",
        71 => "Light snow",
        73 => "Snow",
        75 => "Heavy snow",
        77 => "Snow grains",
        80 => "Light showers",
        81 => "Showers",
        82 => "Heavy showers",
        85 => "Snow showers",
        86 => "Heavy snow showers",
        95 => "Thunderstorm",
        96 | 99 => "Thunderstorm with hail",
        _ => "Unsettled",
    }
}

/// The side of one map tile in points.
pub const TILE: f64 = 256.0;

/// A point in Web Mercator pixels at a zoom level (`mercator`).
pub fn mercator(lat: f64, lon: f64, zoom: u32) -> (f64, f64) {
    let scale = TILE * f64::from(2u32.pow(zoom));
    let sin = lat.clamp(-85.05, 85.05).to_radians().sin();
    ((lon + 180.0) / 360.0 * scale, (0.5 - ((1.0 + sin) / (1.0 - sin)).ln() / (4.0 * std::f64::consts::PI)) * scale)
}

/// The center and zoom that show every place inside `width` by `height` points (`mapFrame`).
pub fn map_frame(places: &[Place], width: f64, height: f64) -> (f64, f64, u32) {
    let fold = |pick: fn(&Place) -> f64| {
        places.iter().map(pick).fold((f64::MAX, f64::MIN), |(low, high), value| (low.min(value), high.max(value)))
    };
    let ((south, north), (west, east)) = (fold(|place| place.lat), fold(|place| place.lon));
    let (lat, lon) = ((south + north) / 2.0, (west + east) / 2.0);
    if places.len() <= 1 {
        return (lat, lon, 14);
    }
    let fits = |zoom: &u32| {
        let (ax, ay) = mercator(north, west, *zoom);
        let (bx, by) = mercator(south, east, *zoom);
        bx - ax <= width && by - ay <= height
    };
    (lat, lon, (2..=16).rev().find(fits).unwrap_or(1))
}

/// The tile image of a map square, from OpenStreetMap's tile server.
pub fn tile_url(zoom: u32, column: i64, row: i64) -> String {
    let count = i64::from(2u32.pow(zoom));
    format!("https://tile.openstreetmap.org/{zoom}/{}/{row}.png", column.rem_euclid(count))
}

/// Whether the app may fetch this picture for a card: a team logo or a map tile.
pub fn is_card_image(url: &str) -> bool {
    url.starts_with("https://a.espncdn.com/") || url.starts_with("https://tile.openstreetmap.org/")
}

/// The first three letters of the weekday of a `YYYY-MM-DD` date.
pub fn weekday(date: &str) -> &'static str {
    date.parse::<jiff::civil::Date>().map_or("", |day| match day.weekday() {
        jiff::civil::Weekday::Monday => "Mon",
        jiff::civil::Weekday::Tuesday => "Tue",
        jiff::civil::Weekday::Wednesday => "Wed",
        jiff::civil::Weekday::Thursday => "Thu",
        jiff::civil::Weekday::Friday => "Fri",
        jiff::civil::Weekday::Saturday => "Sat",
        jiff::civil::Weekday::Sunday => "Sun",
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_a_card_from_a_tool_output() {
        let output = "NFL games\n\nCard: {\"_tag\":\"Scores\",\"league\":\"NFL\",\"date\":\"2026-12-21\",\"games\":[{\"id\":\"1\",\"state\":\"live\",\"detail\":\"0:59 - 4th\",\"start\":\"2026-12-22T01:15Z\",\"away\":{\"name\":\"New England Patriots\",\"short\":\"NE\",\"score\":\"16\",\"logo\":null,\"winner\":false,\"record\":\"7-6\"},\"home\":{\"name\":\"Kansas City Chiefs\",\"short\":\"KC\",\"score\":\"20\",\"logo\":null,\"winner\":false,\"record\":\"\"},\"link\":null}],\"source\":\"ESPN\"}\n\nBegin with the answer.";
        let Some(Card::Scores { games, .. }) = card_of(output) else { panic!("no scores card") };
        assert_eq!(games[0].state, GameState::Live);
        assert_eq!(games[0].away.score, "16");
        assert!(card_of("Card: nope").is_none());
        assert!(is_card_tool("mcp__cards__scores") && is_card_tool("cards__map") && !is_card_tool("Bash"));
    }

    #[test]
    fn frames_places_and_names_days() {
        let place = |lat, lon| Place { name: String::new(), detail: String::new(), lat, lon };
        assert_eq!(map_frame(&[place(42.36, -71.06), place(40.71, -74.01)], 300.0, 150.0).2, 6);
        assert_eq!(weekday("2026-12-21"), "Mon");
        assert_eq!(sky_of(63), Sky::Rain);
        let board = |state| Card::Scores {
            league: "NFL".into(),
            date: "2026-12-21".into(),
            source: "ESPN".into(),
            games: vec![Game {
                id: "1".into(),
                state,
                detail: String::new(),
                start: String::new(),
                away: Side {
                    name: String::new(),
                    short: String::new(),
                    score: String::new(),
                    logo: None,
                    winner: false,
                    record: String::new(),
                },
                home: Side {
                    name: String::new(),
                    short: String::new(),
                    score: String::new(),
                    logo: None,
                    winner: false,
                    record: String::new(),
                },
                link: None,
                situation: None,
            }],
        };
        assert!(is_due(&board(GameState::Live), 0.0, 30_000.0) && !is_due(&board(GameState::Live), 0.0, 10_000.0));
        assert!(!is_due(&board(GameState::Final), 0.0, 1e12));
        assert_eq!(
            request_of(&board(GameState::Final), "{}").and_then(|asked| asked.date),
            Some(Some("2026-12-21".into()))
        );
    }
}
