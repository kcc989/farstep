//! Settings > Usage (`Usage.ts`): how much is left on each plan, then tokens and cost
//! over the last `USAGE_DAYS` days by day, project and model.

use super::parts::Words as _;
use rune::{El, col, el, row};

use super::cost;
use super::parts::{label, quiet_button, window_head, window_page};
use crate::app::{State, refresh_plan_usage};
use crate::generated::contract::{PlanUsage, Provider, Role, UsageRow};
use crate::generated::tokens::{self, Palette};
use crate::theme::sans;

/// `USAGE_DAYS` in the contract.
const USAGE_DAYS: i64 = 30;

/// `PROVIDER_NAMES`: the short names the plan cards use.
fn provider_name(provider: Provider) -> &'static str {
    match provider {
        Provider::ClaudeSubscription => "Claude",
        Provider::CodexSubscription => "ChatGPT",
        Provider::AntigravitySubscription => "Antigravity",
        Provider::OpenrouterKey => "OpenRouter",
        Provider::AnthropicKey => "Anthropic API",
    }
}

/// "in 3h 12m", "in 2d 4h", or "now".
fn resets_in(at: f64, now: f64) -> String {
    let minutes = ((at - now) / 60_000.0).round().max(0.0) as i64;
    if minutes == 0 {
        return "now".into();
    }
    let (days, hours) = (minutes / 1440, (minutes % 1440) / 60);
    if days > 0 {
        format!("in {days}d {hours}h")
    } else if hours > 0 {
        format!("in {hours}h {}m", minutes % 60)
    } else {
        format!("in {minutes}m")
    }
}

fn checked_ago(at: f64, now: f64) -> String {
    let minutes = ((now - at) / 60_000.0).round();
    if minutes < 1.0 {
        return "Checked just now".into();
    }
    if minutes < 60.0 {
        return format!("Checked {minutes} min ago");
    }
    let hours = (minutes / 60.0).round();
    if hours < 48.0 { format!("Checked {hours} h ago") } else { format!("Checked {} days ago", (hours / 24.0).round()) }
}

fn token_text(value: f64) -> String {
    if value >= 1_000_000.0 {
        format!("{:.1}M", value / 1_000_000.0)
    } else if value >= 1000.0 {
        format!("{}k", (value / 1000.0).round())
    } else {
        format!("{value}")
    }
}

pub fn dollars(value: f64) -> String {
    if value >= 100.0 { format!("${value:.0}") } else { format!("${value:.2}") }
}

/// Credits as a whole number with separators, such as "35,533" (`creditCount`).
pub fn credit_count(credits: f64) -> String {
    let digits = format!("{:.0}", credits.max(0.0));
    let mut text = String::new();
    for (index, digit) in digits.chars().enumerate() {
        if index > 0 && (digits.len() - index).is_multiple_of(3) {
            text.push(',');
        }
        text.push(digit);
    }
    text
}

#[derive(Clone, Default)]
struct Total {
    key: String,
    input: f64,
    output: f64,
    cost: f64,
    calls: f64,
}

/// Sums rows by a key, largest cost first (`totalsBy`).
fn totals_by(rows: &[UsageRow], key_of: impl Fn(&UsageRow) -> String) -> Vec<Total> {
    let mut sums: Vec<Total> = Vec::new();
    for item in rows {
        let key = key_of(item);
        let index = match sums.iter().position(|sum| sum.key == key) {
            Some(index) => index,
            None => {
                sums.push(Total { key, ..Total::default() });
                sums.len() - 1
            }
        };
        let sum = &mut sums[index];
        sum.input += item.input_tokens.0 + item.cache_read_tokens.0 + item.cache_write_tokens.0;
        sum.output += item.output_tokens.0;
        sum.cost += item.cost_usd.0;
        sum.calls += item.calls.0;
    }
    sums.sort_by(|a, b| b.cost.total_cmp(&a.cost));
    sums
}

/// The last `USAGE_DAYS` UTC days as "2026-12-20", oldest first.
fn days_back(now: f64) -> Vec<String> {
    (0..USAGE_DAYS)
        .rev()
        .filter_map(|back| {
            let at = jiff::Timestamp::from_millisecond(now as i64 - back * 86_400_000).ok()?;
            Some(at.strftime("%Y-%m-%d").to_string())
        })
        .collect()
}

/// A raised box with a hairline ring (`.plan-card`, `.usage-tile`).
fn card(p: &Palette) -> El {
    col().py(14.0).px(16.0).radius(tokens::RADIUS_CARD).fill(p.raised.c()).border(1.0, p.line.c()).border_layout()
}

pub fn section_title(p: &Palette, title: &str) -> El {
    label(title, sans(14.0, 21.0, 600.0), p.ink.c())
}

fn plan_card(p: &Palette, plan: &PlanUsage, now: f64) -> El {
    let name = provider_name(plan.provider);
    let mut head = row().gap(8.0).items_center().min_w(0.0).child(label(name, sans(14.0, 21.0, 600.0), p.ink.c()));
    if let Some(badge) = &plan.plan {
        let mut chars = badge.chars();
        let shown = chars.next().map(|first| first.to_uppercase().chain(chars).collect::<String>()).unwrap_or_default();
        head = head.child(row().px(6.0).py(1.0).radius(tokens::RADIUS_PILL).fill(p.sunken.c()).child(label(
            shown,
            sans(tokens::TYPE_MICRO, 16.5, 400.0),
            p.ink2.c(),
        )));
    }
    if !plan.label.is_empty() && plan.label != name {
        head = head.child(label(&plan.label, sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()).truncate());
    }

    let mut body = card(p).gap(12.0).grow(1.0).flex_basis(0.0).min_w(0.0).child(head);
    for window in &plan.windows {
        let left = (100.0 - window.used_percent.0).round();
        let resets = window.resets_at.map(|at| format!(" · resets {}", resets_in(at.0, now))).unwrap_or_default();
        let fill = if left <= 10.0 { p.danger.c() } else { p.signal.c() };
        let share = (left / 100.0).clamp(0.0, 1.0) as f32;
        let meter = row()
            .w_full()
            .h(6.0)
            .radius(tokens::RADIUS_PILL)
            .fill(p.track.c())
            .clip_rounded(999.0)
            .child(el().h(6.0).grow(share).flex_basis(0.0).radius(tokens::RADIUS_PILL).fill(fill))
            .child(el().h(6.0).grow(1.0 - share).flex_basis(0.0));
        body = body.child(
            col()
                .w_full()
                .gap(6.0)
                .child(
                    row()
                        .w_full()
                        .justify_between()
                        .flex_wrap()
                        .gaps(0.0, 8.0)
                        .child(label(&window.label, sans(13.0, 19.5, 400.0), p.ink2.c()).wraps().max_w_full())
                        .child(label(format!("{left}% left{resets}"), sans(13.0, 19.5, 400.0), p.ink3.c())),
                )
                .child(meter),
        );
    }
    let amount = |value: String, rest: String| {
        row()
            .items_end()
            .child(label(value, sans(tokens::TYPE_CARD_TITLE, 30.0, 600.0), p.ink.c()))
            .child(label(rest, sans(13.0, 19.5, 400.0), p.ink3.c()).pb(5.0))
    };
    if let Some(balance) = &plan.balance {
        let rest =
            balance.limit_usd.map_or_else(|| " left".to_owned(), |limit| format!(" left of {}", dollars(limit.0)));
        body = body.child(amount(dollars(balance.remaining_usd.0), rest));
    }
    if let Some(credits) = plan.credits.flatten() {
        body = body.child(amount(credit_count(credits.0), " credits left".to_owned()));
    }
    let note = [plan.note.clone(), plan.checked_at.map(|at| checked_ago(at.0, now))]
        .into_iter()
        .flatten()
        .collect::<Vec<_>>()
        .join(" ");
    body.child(label(note, sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()).wraps())
}

fn plans_section(s: &State, p: &Palette) -> El {
    let mut head = row().w_full().h(32.0).items_center().child(section_title(p, "Plans")).child(el().grow(1.0));
    let plans = s.data.plan_usage.as_deref();
    if plans.is_some_and(|plans| !plans.is_empty()) {
        let text = if s.usage_refreshing { "Checking…" } else { "Check now" };
        head = head.child(quiet_button(p, text).key("usage-check").on_press(refresh_plan_usage));
    }
    let note = |text: &str| label(text, sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()).wraps();
    let body = match plans {
        None if s.data.loaded => super::failed::load(p, "Your plans did not load"),
        None => note("Checking your plans…"),
        Some([]) => note("Sign in to a plan in Settings > Models to see how much is left."),
        Some(plans) => col().w_full().gap(12.0).mt(12.0).children(plans.chunks(2).map(|pair| {
            let mut line = row().w_full().gap(12.0).children(pair.iter().map(|plan| plan_card(p, plan, s.now)));
            if pair.len() == 1 {
                line = line.child(el().grow(1.0).flex_basis(0.0));
            }
            line
        })),
    };
    col().w_full().gap(12.0).child(head).child(body)
}

fn tiles(p: &Palette, all: &Total) -> El {
    let tiles = [
        ("Cost", dollars(all.cost)),
        ("Input tokens", token_text(all.input)),
        ("Output tokens", token_text(all.output)),
        ("Model calls", format!("{}", all.calls)),
    ];
    row().w_full().gap(12.0).mb(24.0).children(tiles.into_iter().map(|(name, value)| {
        card(p)
            .gap(4.0)
            .grow(1.0)
            .flex_basis(0.0)
            .min_w(0.0)
            .child(label(name, sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()))
            .child(label(value, sans(tokens::TYPE_CARD_TITLE, 30.0, 600.0), p.ink.c()))
    }))
}

fn cost_per_day(s: &State, p: &Palette) -> El {
    let days = days_back(s.now);
    let by_day = totals_by(s.data.usage.as_deref().unwrap_or_default(), |item| item.day.clone());
    let cost_of = |day: &str| by_day.iter().find(|total| total.key == day).map_or(0.0, |total| total.cost);
    let peak = days.iter().map(|day| cost_of(day)).fold(0.01, f64::max);
    let height = 119.0;
    let bars = row()
        .w_full()
        .h(120.0)
        .mt(12.0)
        .gap(2.0)
        .items_end()
        .border_sides([0.0, 0.0, 1.0, 0.0], p.line.c())
        .border_layout()
        .children(days.iter().map(|day| {
            let cost = cost_of(day);
            let share = ((cost / peak) * 100.0).max(if cost > 0.0 { 2.0 } else { 0.0 }) as f32 / 100.0;
            let slot = col().grow(1.0).flex_basis(0.0).h(height).justify_end();
            if share > 0.0 {
                // Rounded top corners only: a square strip covers the bottom ones.
                let bar = height * share;
                slot.child(
                    el().w_full()
                        .h(bar)
                        .radius(4.0_f32.min(bar / 2.0))
                        .fill(p.signal.c())
                        .child(el().pin(Some(0.0), None, Some(0.0), Some(0.0)).h(bar.min(4.0)).fill(p.signal.c())),
                )
            } else {
                slot
            }
        }));
    let axis = row()
        .w_full()
        .mt(6.0)
        .child(label(days.first().cloned().unwrap_or_default(), sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()))
        .child(el().grow(1.0))
        .child(label("Today", sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()));
    col().w_full().gap(12.0).child(section_title(p, "Cost per day")).child(bars).child(axis)
}

/// `.usage-table`: a name column, then four right-aligned numbers.
fn table(p: &Palette, title: &str, totals: &[Total], name_of: impl Fn(&str) -> String) -> El {
    let cell = |text: String, weight: f32, color, numeric: bool, grow: f32| {
        let inner = label(text, sans(13.0, 19.5, weight), color).truncate();
        let base = row().grow(grow).flex_basis(0.0).min_w(0.0).py(8.0).px(4.0);
        if numeric { base.justify_end().child(inner) } else { base.child(inner) }
    };
    let line =
        |cells: Vec<El>| row().w_full().children(cells).border_sides([0.0, 0.0, 1.0, 0.0], p.line.c()).border_layout();
    let first = if title == "By project" { "Project" } else { "Model" };
    let mut rows = vec![line(
        [(first, false), ("Input", true), ("Output", true), ("Calls", true), ("Cost", true)]
            .into_iter()
            .enumerate()
            .map(|(index, (name, numeric))| {
                cell(name.to_owned(), 500.0, p.ink3.c(), numeric, if index == 0 { 1.6 } else { 1.0 })
            })
            .collect(),
    )];
    rows.extend(totals.iter().map(|total| {
        let values = [
            name_of(&total.key),
            token_text(total.input),
            token_text(total.output),
            format!("{}", total.calls),
            dollars(total.cost),
        ];
        line(
            values
                .into_iter()
                .enumerate()
                .map(|(index, value)| cell(value, 400.0, p.ink.c(), index > 0, if index == 0 { 1.6 } else { 1.0 }))
                .collect(),
        )
    }));
    col().w_full().gap(12.0).child(section_title(p, title)).child(col().w_full().mt(8.0).children(rows))
}

fn empty(p: &Palette) -> El {
    col()
        .w_full()
        .py(36.0)
        .px(32.0)
        .items_center()
        .radius(tokens::RADIUS_CARD)
        .fill(p.sunken.c())
        .border(1.0, p.line.c())
        .child(label("No usage yet", sans(tokens::TYPE_CARD_TITLE, 26.0, 600.0), p.ink.c()).mb(8.0))
        .child(label("Usage appears here after the first agent turn.", sans(14.0, 21.0, 400.0), p.ink2.c()).mb(16.0))
}

pub fn view(s: &State, p: &Palette) -> El {
    let rows = s.data.usage.as_deref().unwrap_or_default();
    let all = totals_by(rows, |_| "all".to_owned()).into_iter().next().unwrap_or_default();
    let sub = format!(
        "How much is left on each plan, then tokens and cost over the last {USAGE_DAYS} days. For a subscription the cost is what the same calls would cost on the API."
    );
    let head = window_head(p, "Usage", &sub, None);
    let mut children = vec![plans_section(s, p), tiles(p, &all), cost_per_day(s, p)];
    if s.data.me.as_ref().is_some_and(|me| me.role == Role::Admin) {
        children.push(cost::section(s, p));
    }
    if s.data.usage.is_none() {
        children.push(if s.data.loaded {
            super::failed::load(p, "Your usage did not load")
        } else {
            label("Loading", sans(14.0, 21.0, 400.0), p.ink3.c())
        });
    } else if rows.is_empty() {
        children.push(empty(p));
    } else {
        let name_of = |id: &str| {
            s.data
                .projects
                .iter()
                .find(|project| project.id == id)
                .map_or_else(|| id.to_owned(), |project| project.name.clone())
        };
        children.push(table(p, "By project", &totals_by(rows, |item| item.project_id.clone()), name_of));
        children.push(table(p, "By model", &totals_by(rows, |item| item.model.clone()), str::to_owned));
    }
    window_page(head, children)
}
