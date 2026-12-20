//! Scheduled task times, as `packages/contract/src/Schedule.ts` reads them: five-field
//! cron expressions in an IANA time zone.

use jiff::civil::{Date, Time};
use jiff::tz::TimeZone;
use jiff::{Timestamp, ZonedDateTime};

const WEEKDAYS: [&str; 7] = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

fn plain(value: &str, max: u32) -> Option<u32> {
    value.parse::<u32>().ok().filter(|n| *n <= max && value.bytes().all(|b| b.is_ascii_digit()))
}

/// A sentence for the schedule, such as "Weekdays at 09:00" (`describeCron`).
pub fn describe(cron: &str) -> String {
    let parts: Vec<&str> = cron.split_whitespace().collect();
    let custom = || format!("Cron {cron}");
    let [minute, hour, day, month, weekday] = parts[..] else { return custom() };
    let Some(m) = plain(minute, 59) else { return custom() };
    if day != "*" || month != "*" {
        return custom();
    }
    if hour == "*" && weekday == "*" {
        return format!("Hourly at :{m:02}");
    }
    let Some(h) = plain(hour, 23) else { return custom() };
    let time = format!("{h:02}:{m:02}");
    match weekday {
        "*" => format!("Daily at {time}"),
        "1-5" => format!("Weekdays at {time}"),
        other => match plain(other, 6) {
            Some(index) => format!("{}s at {time}", WEEKDAYS[index as usize]),
            None => custom(),
        },
    }
}

/// The values one cron field allows: `*`, numbers, ranges, lists and `/` steps.
fn field(text: &str, low: u32, high: u32) -> Option<Vec<bool>> {
    let mut allowed = vec![false; high as usize + 1];
    for part in text.split(',') {
        let (range, step) = match part.split_once('/') {
            Some((range, step)) => (range, step.parse::<u32>().ok().filter(|s| *s > 0)?),
            None => (part, 1),
        };
        let (from, to) = match range {
            "*" => (low, high),
            _ => match range.split_once('-') {
                Some((a, b)) => (a.parse().ok()?, b.parse().ok()?),
                None => {
                    let n = range.parse().ok()?;
                    (n, if step > 1 { high } else { n })
                }
            },
        };
        if from < low || to > high || from > to {
            return None;
        }
        for value in (from..=to).step_by(step as usize) {
            allowed[value as usize] = true;
        }
    }
    Some(allowed)
}

/// The first run after `now` (epoch ms), or nothing when the schedule never runs or
/// does not parse.
pub fn next_run(cron: &str, time_zone: &str, now: f64) -> Option<ZonedDateTime> {
    next_runs(cron, time_zone, now, 1).into_iter().next()
}

/// The next `count` runs after `now` (epoch ms); empty when the schedule does not parse.
/// Looks a little over a year ahead.
pub fn next_runs(cron: &str, time_zone: &str, now: f64, count: usize) -> Vec<ZonedDateTime> {
    let mut out = Vec::new();
    let parts: Vec<&str> = cron.split_whitespace().collect();
    let [minute, hour, day, month, weekday] = parts[..] else { return out };
    let parsed = (|| {
        Some((
            field(minute, 0, 59)?,
            field(hour, 0, 23)?,
            field(day, 1, 31)?,
            field(month, 1, 12)?,
            field(weekday, 0, 7)?,
        ))
    })();
    let Some((minutes, hours, days, months, mut weekdays)) = parsed else { return out };
    // 7 is Sunday too.
    weekdays[0] |= weekdays[7];
    let Ok(tz) = TimeZone::get(time_zone) else { return out };
    let Ok(start) = Timestamp::from_millisecond(now as i64).map(|t| t.to_zoned_datetime(tz.clone())) else {
        return out;
    };
    let mut date: Date = start.date();
    for _ in 0..400 {
        let dow = date.weekday().to_sunday_zero_offset() as usize;
        let day_ok = match (day == "*", weekday == "*") {
            (false, false) => days[date.day() as usize] || weekdays[dow],
            _ => days[date.day() as usize] && weekdays[dow],
        };
        if day_ok && months[date.month() as usize] {
            for h in (0..24).filter(|h| hours[*h as usize]) {
                for m in (0..60).filter(|m| minutes[*m as usize]) {
                    let Ok(time) = Time::new(h, m, 0, 0) else { continue };
                    let Ok(at) = date.to_datetime(time).to_zoned_datetime(tz.clone()) else { continue };
                    if at > start {
                        out.push(at);
                        if out.len() >= count {
                            return out;
                        }
                    }
                }
            }
        }
        let Ok(next) = date.tomorrow() else { return out };
        date = next;
    }
    out
}

/// How a task repeats, as the form offers it (`Repeat`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Repeat {
    Hourly,
    Daily,
    Weekdays,
    Weekly,
    Custom,
}

pub const REPEATS: [(Repeat, &str, &str); 5] = [
    (Repeat::Hourly, "hourly", "Every hour"),
    (Repeat::Daily, "daily", "Every day"),
    (Repeat::Weekdays, "weekdays", "Every weekday"),
    (Repeat::Weekly, "weekly", "Every week"),
    (Repeat::Custom, "custom", "Custom cron"),
];

pub fn weekday_name(index: u32) -> &'static str {
    WEEKDAYS.get(index as usize).copied().unwrap_or("Monday")
}

/// `HH:MM` to hour and minute (`parseTime`).
fn parse_time(time: &str) -> Option<(u32, u32)> {
    let (h, m) = time.trim().split_once(':')?;
    let ok =
        |t: &str, len: std::ops::RangeInclusive<usize>| len.contains(&t.len()) && t.bytes().all(|b| b.is_ascii_digit());
    if !ok(h, 1..=2) || !ok(m, 2..=2) {
        return None;
    }
    let (h, m) = (h.parse().ok()?, m.parse().ok()?);
    (h <= 23 && m <= 59).then_some((h, m))
}

/// The cron expression for a repeat choice; `Custom` passes the expression through (`cronFor`).
pub fn cron_for(repeat: Repeat, time: &str, weekday: u32, custom: &str) -> String {
    let (h, m) = parse_time(time).unwrap_or((9, 0));
    match repeat {
        Repeat::Hourly => format!("{m} * * * *"),
        Repeat::Daily => format!("{m} {h} * * *"),
        Repeat::Weekdays => format!("{m} {h} * * 1-5"),
        Repeat::Weekly => format!("{m} {h} * * {weekday}"),
        Repeat::Custom => custom.split_whitespace().collect::<Vec<_>>().join(" "),
    }
}

/// The repeat choice, time and weekday a cron expression came from (`repeatOf`).
pub fn repeat_of(cron: &str) -> (Repeat, String, u32) {
    let parts: Vec<&str> = cron.split_whitespace().collect();
    let get = |i: usize| parts.get(i).copied().unwrap_or("");
    let (minute, hour, day, month, weekday) = (get(0), get(1), get(2), get(3), get(4));
    let time = match (plain(hour, 23), plain(minute, 59)) {
        (Some(h), Some(m)) => format!("{h:02}:{m:02}"),
        _ => "09:00".into(),
    };
    if parts.len() != 5 || day != "*" || month != "*" || plain(minute, 59).is_none() {
        return (Repeat::Custom, time, 1);
    }
    if hour == "*" && weekday == "*" {
        return (Repeat::Hourly, format!("00:{:02}", plain(minute, 59).unwrap_or(0)), 1);
    }
    if plain(hour, 23).is_none() {
        return (Repeat::Custom, time, 1);
    }
    match weekday {
        "*" => (Repeat::Daily, time, 1),
        "1-5" => (Repeat::Weekdays, time, 1),
        other => match plain(other, 6) {
            Some(index) => (Repeat::Weekly, time, index),
            None => (Repeat::Custom, time, 1),
        },
    }
}

/// Why a schedule cannot be saved, or `None` when it can (`scheduleProblem`).
pub fn problem(cron: &str, time_zone: &str, now: f64) -> Option<String> {
    if TimeZone::get(time_zone).is_err() {
        return Some(format!("Unknown time zone {time_zone}"));
    }
    let parts: Vec<&str> = cron.split_whitespace().collect();
    let parses = parts.len() == 5
        && field(parts[0], 0, 59).is_some()
        && field(parts[1], 0, 23).is_some()
        && field(parts[2], 1, 31).is_some()
        && field(parts[3], 1, 12).is_some()
        && field(parts[4], 0, 7).is_some();
    if !parses {
        return Some("Use a cron expression with five fields".into());
    }
    let runs = next_runs(cron, time_zone, now, 8);
    let too_close = runs
        .windows(2)
        .any(|pair| pair[1].timestamp().as_millisecond() - pair[0].timestamp().as_millisecond() < MIN_GAP_MS);
    if too_close {
        return Some("Runs must be at least 15 minutes apart".into());
    }
    runs.is_empty().then(|| "This schedule never runs".into())
}

/// Two runs of one task must be at least this far apart (`MIN_GAP_MS`).
const MIN_GAP_MS: i64 = 15 * 60_000;

/// "Mon, Dec 21, 9:00 AM", as `Intl.DateTimeFormat` writes it in en-US.
pub fn when(at: &ZonedDateTime) -> String {
    let hour = at.hour();
    let (twelve, half) = (if hour % 12 == 0 { 12 } else { hour % 12 }, if hour < 12 { "AM" } else { "PM" });
    format!("{}, {} {}, {twelve}:{:02} {half}", at.strftime("%a"), at.strftime("%b"), at.day(), at.minute())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn describes_and_finds_the_next_run() {
        assert_eq!(describe("0 9 * * 1-5"), "Weekdays at 09:00");
        assert_eq!(describe("0 7 * * 1"), "Mondays at 07:00");
        assert_eq!(describe("*/5 * * * *"), "Cron */5 * * * *");
        // Sunday 2026-12-20 12:00 UTC: the next weekday 09:00 in New York is Monday.
        let now = 1_797_768_000_000.0;
        let next = next_run("0 9 * * 1-5", "America/New_York", now).map(|at| when(&at));
        assert_eq!(next.as_deref(), Some("Mon, Dec 21, 9:00 AM"));
        assert_eq!(cron_for(Repeat::Weekly, "07:30", 2, ""), "30 7 * * 2");
        assert_eq!(repeat_of("30 7 * * 2"), (Repeat::Weekly, "07:30".into(), 2));
        assert_eq!(problem("*/5 * * * *", "UTC", now).as_deref(), Some("Runs must be at least 15 minutes apart"));
        assert_eq!(problem("0 9 * * 1-5", "Nowhere/City", now).as_deref(), Some("Unknown time zone Nowhere/City"));
    }
}
