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

/// The first run after `now` (epoch ms), or nothing when the schedule does not parse or does not
/// run for a little over a year.
pub fn next_run(cron: &str, time_zone: &str, now: f64) -> Option<ZonedDateTime> {
    let parts: Vec<&str> = cron.split_whitespace().collect();
    let [minute, hour, day, month, weekday] = parts[..] else { return None };
    let (minutes, hours, days, months, mut weekdays) =
        (field(minute, 0, 59)?, field(hour, 0, 23)?, field(day, 1, 31)?, field(month, 1, 12)?, field(weekday, 0, 7)?);
    // 7 is Sunday too.
    weekdays[0] |= weekdays[7];
    let tz = TimeZone::get(time_zone).ok()?;
    let start = Timestamp::from_millisecond(now as i64).ok()?.to_zoned_datetime(tz.clone());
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
                        return Some(at);
                    }
                }
            }
        }
        date = date.tomorrow().ok()?;
    }
    None
}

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
    }
}
