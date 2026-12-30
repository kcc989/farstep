//! Settings > Usage > Cloudflare (`CloudflareCost.ts`): what this Farstep's own resources cost
//! this month. Admins only.

use rune::{El, col, el, row};

use super::flat::{bad, buttons, field, input, note, press_if, primary};
use super::integrations::external;
use super::parts::{label, quiet_button};
use super::usage::{credit_count, dollars, section_title};
use crate::app::{State, ago};
use crate::cost::{Busy, connect, disconnect, refresh};
use crate::generated::contract::{CloudflareCost, CloudflareCostLine, CloudflareCostOther};
use crate::generated::network::CLOUDFLARE_USAGE_TOKEN_URL;
use crate::generated::tokens::{self, Palette};
use crate::theme::sans;

/// `WORKERS_PLAN_USD`.
const PLAN_USD: u32 = 5;

/// How wide the columns are: Resource, Used, Whole account, Included, Cost.
const COLUMNS: [f32; 5] = [1.3, 1.6, 1.0, 0.8, 0.7];

/// An amount in its unit, short: "123.5", "41.3K", "7.4M".
fn amount(value: f64) -> String {
    if value > 0.0 && value < 0.1 {
        return "<0.1".into();
    }
    let (mut value, mut unit) = (value, "");
    if value >= 10_000.0 {
        for next in ["K", "M", "B", "T"] {
            // 999,950 is "1M", not "1000K".
            if (value * 10.0).round() < 10_000.0 {
                break;
            }
            (value, unit) = (value / 1000.0, next);
        }
    }
    let tenths = (value * 10.0).round();
    let whole = credit_count((tenths / 10.0).floor());
    match tenths % 10.0 {
        0.0 => format!("{whole}{unit}"),
        rest => format!("{whole}.{rest}{unit}"),
    }
}

/// The lines that were used, by product, the most expensive product first.
fn by_product(lines: &[CloudflareCostLine]) -> Vec<(&str, f64, Vec<&CloudflareCostLine>)> {
    let mut products: Vec<(&str, f64, Vec<&CloudflareCostLine>)> = Vec::new();
    for line in lines.iter().filter(|line| line.used.0 > 0.0) {
        match products.iter_mut().find(|(product, ..)| *product == line.product) {
            Some((_, cost, items)) => {
                *cost += line.cost_usd.0;
                items.push(line);
            }
            None => products.push((&line.product, line.cost_usd.0, vec![line])),
        }
    }
    products.sort_by(|a, b| b.1.total_cmp(&a.1));
    products
}

/// "2026-12-01" as "December 1".
fn day_name(day: &str) -> String {
    day.parse::<jiff::civil::Date>().map_or_else(|_| day.to_owned(), |date| date.strftime("%B %-d").to_string())
}

fn table(p: &Palette, products: &[(&str, f64, Vec<&CloudflareCostLine>)]) -> El {
    let line = |cells: [String; 5], weight: f32, color: rune::Color, top: f32| {
        row().w_full().border_sides([0.0, 0.0, 1.0, 0.0], p.line.c()).border_layout().children(
            cells.into_iter().zip(COLUMNS).enumerate().map(|(index, (text, share))| {
                let cell = row().grow(share).flex_basis(0.0).min_w(0.0).pt(top).pb(8.0).px(4.0);
                let cell = if index > 0 { cell.justify_end() } else { cell };
                cell.child(label(text, sans(13.0, 19.5, weight), color).truncate())
            }),
        )
    };
    let head = ["Resource", "Used", "Whole account", "Included", "Cost"].map(str::to_owned);
    let mut rows = vec![line(head, 500.0, p.ink3.c(), 8.0)];
    for (product, cost, items) in products {
        let group = [(*product).to_owned(), String::new(), String::new(), String::new(), dollars(*cost)];
        rows.push(line(group, 600.0, p.ink.c(), 14.0));
        rows.extend(items.iter().map(|item| {
            let cells = [
                item.label.clone(),
                format!("{} {}", amount(item.used.0), item.unit),
                amount(item.account_used.0),
                amount(item.included.0),
                dollars(item.cost_usd.0),
            ];
            line(cells, 400.0, p.ink.c(), 8.0)
        }));
    }
    col().w_full().children(rows)
}

/// How many other resources of the account have a line; the others are one sum (`OTHERS_SHOWN`).
const OTHERS_SHOWN: usize = 10;

/// What else in the account costs money, by name.
fn others_table(p: &Palette, others: &[CloudflareCostOther]) -> El {
    let line = |cells: [String; 3], weight: f32, color: rune::Color| {
        row().w_full().border_sides([0.0, 0.0, 1.0, 0.0], p.line.c()).border_layout().children(
            cells.into_iter().zip([3.0, 1.2, 0.7]).enumerate().map(|(index, (text, share))| {
                let cell = row().grow(share).flex_basis(0.0).min_w(0.0).py(8.0).px(4.0);
                let cell = if index > 0 { cell.justify_end() } else { cell };
                cell.child(label(text, sans(13.0, 19.5, weight), color).truncate())
            }),
        )
    };
    let head = ["Also in this account", "Mostly for", "Cost"].map(str::to_owned);
    let (shown, more) = others.split_at(others.len().min(OTHERS_SHOWN));
    let rest = (!more.is_empty()).then(|| {
        let cost: f64 = more.iter().map(|other| other.cost_usd.0).sum();
        line([format!("{} more", more.len()), String::new(), dollars(cost)], 400.0, p.ink.c())
    });
    col()
        .w_full()
        .mt(12.0)
        .child(line(head, 500.0, p.ink3.c()))
        .children(shown.iter().map(|other| {
            line([other.name.clone(), other.product.clone(), dollars(other.cost_usd.0)], 400.0, p.ink.c())
        }))
        .children(rest)
}

fn report(s: &State, p: &Palette, cost: &CloudflareCost) -> Vec<El> {
    let Some(report) = &cost.report else {
        return vec![bad(p, cost.problem.as_deref().unwrap_or("No usage yet."))];
    };
    let products = by_product(&report.lines);
    let total: f64 = products.iter().map(|(_, cost, _)| cost).sum();
    let since = format!(" since {}, plus the ${PLAN_USD} a month Workers plan", day_name(&report.from));
    let sum = row()
        .items_end()
        .child(label(dollars(total), sans(tokens::TYPE_CARD_TITLE, 30.0, 600.0), p.ink.c()))
        .child(label(since, sans(13.0, 19.5, 400.0), p.ink3.c()).pb(5.0));
    let lines = if products.is_empty() {
        note(p, "Cloudflare shows no usage for this Farstep yet.")
    } else {
        table(p, &products)
    };
    let about = "Usage is measured by Cloudflare. Cost is an estimate at list prices: the included amounts are \
                 shared by the whole account, and Farstep gets its part of what is above them. Not counted: model \
                 calls, browser pages, logs, email and the Workers that agents' programs start.";
    let checked = match ago(report.checked_at.0, s.now) {
        now if now == "now" => "Checked just now.".to_owned(),
        text => format!("Checked {text} ago."),
    };
    // The installer's token is part of the deployment.
    let leave = (!cost.installed)
        .then(|| press_if(s.cost.busy.is_none(), quiet_button(p, "Disconnect").key("cost-disconnect"), disconnect));
    let foot = row().gap(4.0).items_center().child(note(p, checked)).children(leave);
    let stale = cost.problem.as_ref().map(|problem| bad(p, format!("Not updated. {problem}")));
    let others = report.others.as_deref().filter(|others| !others.is_empty()).map(|others| others_table(p, others));
    [sum, lines, note(p, about)].into_iter().chain(others).chain(stale).chain([foot]).collect()
}

fn form(s: &State, p: &Palette) -> Vec<El> {
    let about = "See what this Farstep's containers, Workers and storage cost. Create a token in the account Farstep \
                 runs in, then paste it here. It can only read usage numbers. If you connect that account in \
                 Settings > Tools for deploys, you do not need this one.";
    let token = input(p, "cost-token", "Cloudflare usage token", &s.cost.token, true, "")
        .secure()
        .on_edit(|s: &mut State| &mut s.cost.token)
        .on_submit(|s: &mut State, _| connect(s));
    let connecting = s.cost.busy == Some(Busy::Connect);
    let save = primary(p, if connecting { "Checking" } else { "Connect" }).key("cost-connect");
    vec![
        note(p, about),
        row().child(external(p, "Create a token on Cloudflare", false, CLOUDFLARE_USAGE_TOKEN_URL.into())),
        field(p, "API token", token),
        buttons([press_if(!connecting, save, connect)]),
    ]
}

pub fn section(s: &State, p: &Palette) -> El {
    let connected = matches!(&s.cost.cost, Some(Ok(cost)) if cost.connected);
    let check = connected.then(|| {
        let text = if s.cost.busy == Some(Busy::Refresh) { "Checking…" } else { "Check now" };
        quiet_button(p, text).key("cost-check").on_press(refresh)
    });
    let head = row()
        .w_full()
        .h(32.0)
        .items_center()
        .child(section_title(p, "Cloudflare"))
        .child(el().grow(1.0))
        .children(check);
    let body = match &s.cost.cost {
        None => vec![note(p, "Loading")],
        Some(Err(())) => vec![super::failed::load(p, "The Cloudflare cost did not load")],
        Some(Ok(cost)) if cost.connected => report(s, p, cost),
        Some(Ok(_)) => form(s, p),
    };
    let notice = s.cost.notice.as_ref().map(|notice| bad(p, notice));
    col().w_full().gap(12.0).child(head).children(body).children(notice)
}

#[cfg(test)]
mod tests {
    use super::{amount, day_name};

    #[test]
    fn amounts_read_as_on_the_web() {
        let shown = [0.0, 0.04, 595.0, 1016.66, 10_000.0, 41_300.0, 999_950.0, 9.4e6, 2.5e10].map(amount);
        assert_eq!(shown, ["0", "<0.1", "595", "1,016.7", "10K", "41.3K", "1M", "9.4M", "25B"]);
        assert_eq!(day_name("2026-12-01"), "December 1");
    }
}
