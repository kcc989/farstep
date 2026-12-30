//! The cards an answer can carry (`ui/Cards.ts`): a forecast, a scoreboard, a map. Each one
//! is a fixed design drawn from the facts a `cards` tool returned (`card.rs`).

use super::parts::Words as _;
use rune::{El, LineCap, Shape, Tx, canvas, canvas_with, col, el, row};

use super::parts::{icon, label};
use crate::app::State;
use crate::card::{
    Card, Game, GameState, Place, Side, Sky, TILE, WeatherDay, WeatherNow, map_frame, mercator, sky_label, sky_of,
    tile_url, weekday,
};
use crate::generated::color::Rgba;
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::theme::sans;

/// The most days one card draws; the answer's text has the rest.
const MAX_DAYS: usize = 8;

fn ui(weight: f32) -> rune::TextStyle {
    sans(tokens::TYPE_UI, tokens::TYPE_UI * tokens::TYPE_UI_LEADING, weight)
}

fn meta(weight: f32) -> rune::TextStyle {
    sans(tokens::TYPE_META, tokens::TYPE_META * tokens::TYPE_UI_LEADING, weight)
}

/// The pictures a card needs from the network: team logos and map tiles.
pub fn images_of(card: &Card) -> Vec<String> {
    match card {
        Card::Weather { .. } => Vec::new(),
        Card::Scores { games, .. } => {
            games.iter().flat_map(|game| [&game.away, &game.home]).filter_map(|side| side.logo.clone()).collect()
        }
        Card::Map { places, .. } => tiles_of(places).into_iter().map(|(url, ..)| url).collect(),
    }
}

/// "9:31 AM" for facts of today, "Dec 21, 11:02 PM" for older ones (`stampOf`).
fn stamp(at: f64, now: f64) -> String {
    crate::ages::until(now);
    let zone = jiff::tz::TimeZone::system();
    let local = |ms: f64| jiff::Timestamp::from_millisecond(ms as i64).map(|time| time.to_zoned_datetime(zone.clone()));
    let (Ok(time), Ok(today)) = (local(at), local(now)) else { return String::new() };
    time.strftime(if time.date() == today.date() { "%-I:%M %p" } else { "%b %-d, %-I:%M %p" }).to_string()
}

/// The time of a card's facts and its refresh button, after the name of the source.
struct Live {
    text: String,
    button: El,
}

/// One card, by its kind, in the block `id`. A card whose facts can change shows their time
/// and a refresh button; once read again, a line under it says so.
pub fn view(s: &State, p: &Palette, id: &str, card: &Card, at: f64, input: &str) -> El {
    let fresh = s.cards.get(id);
    let (shown, shown_at) = fresh.map_or((card, at), |(card, at)| (card, *at));
    let live = |ink: rune::Color| {
        crate::card::request_of(shown, input)?;
        let busy = s.cards_busy.contains(id);
        let (id, card, input) = (id.to_owned(), shown.clone(), input.to_owned());
        let button = el()
            .size(22.0, 22.0)
            .center()
            .radius(tokens::RADIUS_SMALL)
            .child(icon(&icons::RELOAD_W2, 13.0, if busy { ink.alpha(0.4) } else { ink }))
            .key(format!("card-refresh-{id}"))
            .hover_fill(ink.alpha(0.14))
            .on_press(move |s: &mut State| crate::app::refresh_card(s, &id, &card, &input));
        Some(Live { text: format!(" · as of {}", stamp(shown_at, s.now)), button })
    };
    let body = match shown {
        Card::Weather { place, unit, now, days, source } => {
            weather(place, unit, now, days, source, live(tokens::ON_SKY.c()))
        }
        Card::Scores { league, date, games, source } => scores(s, p, league, date, games, source, live(p.ink3.c())),
        Card::Map { places, .. } => map(s, p, places),
    };
    let failed = s.cards_failed.contains(id).then(|| "Could not refresh.".to_owned());
    let updated = fresh
        .map(|(_, read)| format!("Updated {}. The answer below is from {}.", stamp(*read, s.now), stamp(at, s.now)));
    let note: Vec<String> = failed.into_iter().chain(updated).collect();
    if note.is_empty() {
        return body;
    }
    col().w_full().gap(6.0).child(body).child(label(note.join(" "), meta(400.0), p.ink3.c()))
}

/* ---------- Weather ---------- */

fn sky_colors(sky: Sky, day: bool) -> [Rgba; 2] {
    match (day, sky) {
        (false, _) => tokens::SKY_NIGHT,
        (_, Sky::Clear) => tokens::SKY_CLEAR,
        (_, Sky::Partly) => tokens::SKY_PARTLY,
        (_, Sky::Cloudy) => tokens::SKY_CLOUDY,
        (_, Sky::Fog) => tokens::SKY_FOG,
        (_, Sky::Rain) => tokens::SKY_RAIN,
        (_, Sky::Snow) => tokens::SKY_SNOW,
        (_, Sky::Storm) => tokens::SKY_STORM,
    }
}

fn sky_icon(sky: Sky) -> &'static rune::Icon {
    match sky {
        Sky::Clear => &icons::SUN,
        Sky::Partly => &icons::CLOUD_SUN,
        Sky::Cloudy => &icons::CLOUD,
        Sky::Fog => &icons::FOG,
        Sky::Rain => &icons::CLOUD_RAIN,
        Sky::Snow => &icons::CLOUD_SNOW,
        Sky::Storm => &icons::CLOUD_BOLT,
    }
}

/// `color-mix(in srgb, <color> 70%, black)`: the band under the sky that holds the days.
fn shade(color: Rgba) -> Rgba {
    let part = |shift: u32| ((f64::from((color.rgb >> shift) & 0xFF) * 0.7).round() as u32) << shift;
    Rgba::hex(part(16) | part(8) | part(0), color.alpha)
}

/// A number as the card writes it: whole, or with its one decimal.
fn degrees(value: f64) -> String {
    if value.fract() == 0.0 { format!("{value:.0}°") } else { format!("{value}°") }
}

fn weather(place: &str, unit: &str, now: &WeatherNow, days: &[WeatherDay], source: &str, live: Option<Live>) -> El {
    let white = tokens::ON_SKY.c();
    let (stamp, button) = live.map_or((String::new(), None), |live| (live.text, Some(live.button.ml(-10.0))));
    let [top, bottom] = sky_colors(sky_of(now.code), now.day);
    let line = format!("{} · Feels like {}{unit}", sky_label(now.code), degrees(now.feels));
    let head = col()
        .w_full()
        .pt(16.0)
        .px(18.0)
        .pb(14.0)
        .child(label(place, ui(500.0), white))
        .child(label(degrees(now.temp), sans(44.0, 48.4, 400.0), white).mt(34.0))
        .child(
            row()
                .w_full()
                .mt(2.0)
                .gap(16.0)
                .child(label(line, ui(400.0), white).grow(1.0).flex_basis(0.0).min_w(0.0).truncate())
                .items_center()
                .child(label(format!("Weather data from {source}{stamp}"), ui(400.0), white.alpha(0.85)))
                .children(button),
        );
    let days = &days[..days.len().min(MAX_DAYS)];
    let card = col()
        .w_full()
        .radius(tokens::RADIUS_SHEET)
        .clip_rounded(tokens::RADIUS_SHEET)
        .linear_gradient(std::f32::consts::PI, [(0.0, top.c()), (1.0, bottom.c())])
        .child(head);
    if days.is_empty() { card } else { card.child(week(days, shade(bottom))) }
}

/// The height of the curve's chart and of the band that holds it.
const CHART: f32 = 96.0;
const BAND: f32 = 148.0;

/// The days of a forecast under a curve that runs through each day's high.
fn week(days: &[WeatherDay], fill: Rgba) -> El {
    let white = tokens::ON_SKY.c();
    let low = days.iter().map(|day| day.high).fold(f64::MAX, f64::min);
    let span = days.iter().map(|day| day.high).fold(f64::MIN, f64::max) - low;
    // Between 30% and 72% of the chart's height, as a share of it.
    let heights: Vec<f32> = days
        .iter()
        .map(|day| if span == 0.0 { 0.52 } else { (0.72 - (day.high - low) / span * 0.42) as f32 })
        .collect();
    let curve = {
        let heights = heights.clone();
        canvas_with(move |[width, height], _| {
            let step = width / heights.len() as f32;
            let at = |index: usize| (step * (index as f32 + 0.5), heights[index] * height);
            let (first, last) = (at(0), at(heights.len() - 1));
            let mut d = format!("M0 {} L{} {}", first.1, first.0, first.1);
            for index in 1..heights.len() {
                let (before, point) = (at(index - 1), at(index));
                let (a, b) = (before.0 + step / 2.0, point.0 - step / 2.0);
                d.push_str(&format!(" C{a} {} {b} {} {} {}", before.1, point.1, point.0, point.1));
            }
            d.push_str(&format!(" L{width} {}", last.1));
            let area = format!("{d} L{width} {height} L0 {height} Z");
            Shape::new().fill_svg(&area, white.alpha(0.07)).stroke_svg(&d, 1.5, LineCap::Butt, white.alpha(0.8))
        })
        .w_full()
        .h(CHART)
    };
    let columns = days.iter().zip(&heights).map(|(day, height)| {
        let sky = sky_of(day.code);
        let chance = day.wet.filter(|wet| *wet >= 40.0 && matches!(sky, Sky::Rain | Sky::Snow | Sky::Storm));
        let glyph = match (chance, sky) {
            (Some(_), Sky::Snow) => &icons::CLOUD_SNOW,
            (Some(_), _) => &icons::DROP,
            (None, _) => sky_icon(sky),
        };
        let mark = row()
            .h(18.0)
            .gap(3.0)
            .items_center()
            .child(icon(glyph, 15.0, white))
            .children(chance.map(|wet| label(format!("{wet:.0}%"), meta(400.0), white)));
        col()
            .grow(1.0)
            .flex_basis(0.0)
            .min_w(0.0)
            .h(BAND)
            .pb(10.0)
            .gap(1.0)
            .items_center()
            .child(el().h((height * CHART).round() - 27.0))
            .child(label(degrees(day.high), ui(400.0), white))
            .child(el().grow(1.0))
            .child(label(weekday(&day.date), meta(400.0), white))
            .child(mark)
    });
    // The curve takes no room: the columns stand over it.
    col().w_full().h(BAND).fill(fill.c()).child(curve).child(row().w_full().h(BAND).mt(-CHART).children(columns))
}

/* ---------- Scores ---------- */

/// "Mon, Dec 21" for a `YYYY-MM-DD` date.
fn day_title(date: &str) -> String {
    date.get(..10)
        .and_then(|day| day.parse::<jiff::civil::Date>().ok())
        .map(|day| day.strftime("%a, %b %-d").to_string())
        .unwrap_or_default()
}

/// The local time a game starts at.
fn start_time(start: &str) -> String {
    // The feed leaves the seconds out ("2026-12-22T01:15Z").
    let full = if start.len() == 17 { start.replace('Z', ":00Z") } else { start.to_owned() };
    full.parse::<jiff::Timestamp>()
        .map(|at| at.to_zoned_datetime(jiff::tz::TimeZone::system()).strftime("%-I:%M %p").to_string())
        .unwrap_or_default()
}

/// A picture the app fetched for a card, once it is there.
fn picture<'a>(s: &'a State, url: &str) -> Option<&'a rune::Image> {
    s.favicons.get(url).filter(|image| image.is_ready() && image.error().is_none())
}

fn side_row(s: &State, p: &Palette, side: &Side, game: &Game, alone: bool) -> El {
    let lost = game.state == GameState::Final && !side.winner;
    let (ink, weight) = if lost { (p.ink3.c(), 400.0) } else { (p.ink.c(), 500.0) };
    let logo = match side.logo.as_deref().and_then(|url| picture(s, url)) {
        Some(image) => el().size(22.0, 22.0).pixels_fit(image.pixels(), rune::SurfaceFit::Fit),
        None => {
            let letter: String = side.short.chars().take(1).collect();
            el().size(22.0, 22.0).center().child(label(letter, sans(tokens::TYPE_MICRO, 11.0, 600.0), p.ink3.c()))
        }
    };
    let record = (alone && !side.record.is_empty()).then(|| label(&side.record, meta(400.0), p.ink3.c()));
    row()
        .w_full()
        .gap(8.0)
        .items_center()
        .child(logo)
        .child(label(&side.name, ui(weight), ink).min_w(0.0).truncate())
        .children(record)
        .child(el().grow(1.0))
        .child(label(&side.score, ui(if lost { 400.0 } else { 600.0 }), ink))
}

fn game_view(s: &State, p: &Palette, game: &Game, alone: bool) -> El {
    let live = game.state == GameState::Live;
    let status = match game.state {
        GameState::Before => Some(start_time(&game.start)).filter(|time| !time.is_empty()),
        _ => None,
    }
    .unwrap_or_else(|| if game.detail.is_empty() { "Final".to_owned() } else { game.detail.clone() });
    let (ink, weight) = if live { (p.ink.c(), 500.0) } else { (p.ink3.c(), 400.0) };
    let dot = live.then(|| el().size(6.0, 6.0).radius(tokens::RADIUS_PILL).fill(p.danger.c()));
    let situation = game
        .situation
        .as_deref()
        .map(|text| el().w_full().pl(30.0).child(label(text, meta(400.0), p.ink3.c()).wraps().w_full()));
    let sides = col()
        .grow(1.0)
        .flex_basis(0.0)
        .min_w(0.0)
        .gap(6.0)
        .child(side_row(s, p, &game.away, game, alone))
        .child(side_row(s, p, &game.home, game, alone))
        .children(situation);
    let body = row()
        .grow(1.0)
        .flex_basis(0.0)
        .min_w(0.0)
        .py(10.0)
        .px(16.0)
        .gap(14.0)
        .items_center()
        .fill(p.raised.c())
        .child(sides)
        .child(row().w(76.0).gap(6.0).items_center().justify_end().children(dot).child(label(
            status,
            meta(weight),
            ink,
        )));
    match game.link.clone() {
        None => body,
        Some(link) => body.key(format!("game-{}", game.id)).hover_fill(p.sunken.c()).on_press(
            move |_: &mut State, tx: &mut Tx| {
                let _ = tx.open_url_redacted(&link);
            },
        ),
    }
}

fn scores(s: &State, p: &Palette, league: &str, date: &str, games: &[Game], source: &str, live: Option<Live>) -> El {
    let (stamp, button) = live.map_or((String::new(), None), |live| (live.text, Some(live.button.ml(-4.0))));
    let alone = games.len() == 1;
    let head = row()
        .w_full()
        .pt(12.0)
        .px(16.0)
        .pb(10.0)
        .gap(8.0)
        .items_center()
        .child(label(league, ui(600.0), p.ink.c()))
        .child(label(day_title(date), meta(400.0), p.ink3.c()))
        .child(el().grow(1.0))
        .child(label(format!("Scores from {source}{stamp}"), meta(400.0), p.ink3.c()))
        .children(button);
    // Two games a line, with a hairline between them (`.games`).
    let lines = games.chunks(if alone { 1 } else { 2 }).map(|pair| {
        row().w_full().gap(1.0).fill(p.line.c()).children(pair.iter().map(|game| game_view(s, p, game, alone)))
    });
    let card = col()
        .w_full()
        .radius(tokens::RADIUS_SHEET)
        .clip_rounded(tokens::RADIUS_SHEET)
        .fill(p.raised.c())
        .border(1.0, p.line.c())
        .child(head)
        .child(col().w_full().pt(1.0).gap(1.0).fill(p.line.c()).children(lines));
    if alone { card.max_w(420.0) } else { card }
}

/* ---------- Map ---------- */

/// The box the places must fit in, smaller than the card so no pin sits on an edge.
const FIT: (f64, f64) = (300.0, 150.0);

/// How far the tiles reach from the center, so a wide card has no gap.
const REACH: (f64, f64) = (420.0, 150.0);

/// The height of the map.
const VIEW: f32 = 260.0;

/// The pin's shape in a 26 by 33 box: a round head over a point.
const PIN: &str = "M13 32 C13 32 2 20.5 2 13 A11 11 0 1 1 24 13 C24 20.5 13 32 13 32 Z";

/// Each tile of the map with where its corner is from the center of the view.
fn tiles_of(places: &[Place]) -> Vec<(String, f32, f32)> {
    if places.is_empty() {
        return Vec::new();
    }
    let (lat, lon, zoom) = map_frame(places, FIT.0, FIT.1);
    let (x, y) = mercator(lat, lon, zoom);
    let count = i64::from(2u32.pow(zoom));
    let span =
        |center: f64, reach: f64| ((center - reach) / TILE).floor() as i64..=((center + reach) / TILE).floor() as i64;
    span(y, REACH.1)
        .filter(|line| (0..count).contains(line))
        .flat_map(|line| span(x, REACH.0).map(move |column| (column, line)))
        .map(|(column, line)| {
            let (left, top) = ((column as f64 * TILE - x).round() as f32, (line as f64 * TILE - y).round() as f32);
            (tile_url(zoom, column, line), left, top)
        })
        .collect()
}

fn open_place(place: &Place) -> impl Fn(&mut State, &mut Tx) + 'static {
    let (lat, lon) = (place.lat, place.lon);
    let url = format!("https://www.openstreetmap.org/?mlat={lat}&mlon={lon}#map=16/{lat}/{lon}");
    move |_: &mut State, tx: &mut Tx| {
        let _ = tx.open_url_redacted(&url);
    }
}

fn map(s: &State, p: &Palette, places: &[Place]) -> El {
    let many = places.len() > 1;
    let white = tokens::ON_SKY.c();
    let tiles = tiles_of(places).into_iter().filter_map(|(url, left, top)| {
        let image = picture(s, &url)?;
        Some(el().size(TILE as f32, TILE as f32).pixels_fit(image.pixels(), rune::SurfaceFit::Fit).absolute(left, top))
    });
    let (lat, lon, zoom) = map_frame(places, FIT.0, FIT.1);
    let center = mercator(lat, lon, zoom);
    let pins = places.iter().enumerate().map(|(index, place)| {
        let at = mercator(place.lat, place.lon, zoom);
        let number = if many { (index + 1).to_string() } else { String::new() };
        let shape = Shape::new().fill_svg(PIN, p.danger.c()).stroke_svg(PIN, 2.0, LineCap::Round, white);
        el().size(26.0, 33.0)
            .key(format!("pin-{index}"))
            .child(canvas(shape).size(26.0, 33.0).absolute(0.0, 0.0))
            .child(el().size(26.0, 26.0).center().child(label(number, sans(tokens::TYPE_META, 12.5, 600.0), white)))
            .absolute((at.0 - center.0).round() as f32 - 13.0, (at.1 - center.1).round() as f32 - 32.0)
            .on_press(open_place(place))
    });
    // The tiles and pins hang from the middle of the view, so the card can be any width.
    let middle = el().size(0.0, 0.0).children(tiles).children(pins);
    let credit = el()
        .py(1.0)
        .px(6.0)
        .radius(tokens::RADIUS_SMALL)
        .fill(p.raised.c().alpha(0.85))
        .child(label("© OpenStreetMap", sans(tokens::TYPE_MICRO, 16.5, 400.0), p.ink2.c()))
        .key("map-credit")
        .on_press(|_: &mut State, tx: &mut Tx| {
            let _ = tx.open_url_redacted("https://www.openstreetmap.org/copyright");
        });
    let view = col()
        .w_full()
        .h(VIEW)
        .fill(p.sunken.c())
        .child(row().w_full().h(VIEW / 2.0).justify_center().items_end().child(middle))
        .child(row().w_full().h(VIEW / 2.0).px(6.0).pb(6.0).justify_end().items_end().child(credit));
    let list = places.iter().enumerate().map(|(index, place)| {
        let number =
            el().size(22.0, 22.0).center().radius(tokens::RADIUS_PILL).fill(p.sunken.c()).border(1.0, p.line.c());
        let number = match many {
            true => number.child(label((index + 1).to_string(), sans(tokens::TYPE_META, 12.5, 600.0), p.ink2.c())),
            false => number.child(icon(&icons::MAP_PIN_W2, 13.0, p.ink2.c())),
        };
        let detail = (!place.detail.is_empty())
            .then(|| label(&place.detail, meta(400.0), p.ink3.c()).w_full().min_w(0.0).truncate());
        let text = col()
            .grow(1.0)
            .flex_basis(0.0)
            .min_w(0.0)
            .child(label(&place.name, ui(500.0), p.ink.c()).w_full().min_w(0.0).truncate())
            .children(detail);
        let line = row()
            .w_full()
            .py(10.0)
            .px(14.0)
            .gap(10.0)
            .items_center()
            .fill(p.raised.c())
            .hover_fill(p.sunken.c())
            .child(number)
            .child(text)
            .child(icon(&icons::EXTERNAL_W2, 13.0, p.ink3.c()))
            .key(format!("place-{index}"))
            .on_press(open_place(place));
        col().w_full().child(el().w_full().h(1.0).fill(p.line.c())).child(line)
    });
    col()
        .w_full()
        .radius(tokens::RADIUS_SHEET)
        .clip_rounded(tokens::RADIUS_SHEET)
        .fill(p.raised.c())
        .border(1.0, p.line.c())
        .child(view)
        .children(list)
}
