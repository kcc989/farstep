//! The message box (`Composer.ts`): the plus menu, the text and Send or Stop on one line, and
//! below it, as small plain text, the model with its effort, and a ring
//! for how much of the plan's weekly limit is used.

use rune::{Align, Color, El, LineCap, PopupItem, PopupMenu, Shape, Side, Tx, canvas, col, el, row, text_input};

use super::parts::{
    TEXT_BOX, answering_card, button, elevate, home_model_picker, icon, label, model_picker, ring, scrolling_field,
    spinner, staged_files,
};
use crate::app::{
    METER_BARS, Route, State, Voice, cancel_voice, finish_voice, hears, pick_files, read_plan_usage, send, send_text,
    stage_pasted, start_voice, stop_thread,
};
use crate::beside::on_side;
use crate::generated::contract::{ContextUsage, PlanUsage, ThreadKind, ThreadState, UsageWindow};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::keys::in_box;
use crate::theme::{self, sans};

/// Share of the window above which the chat says that the context is almost full.
const CONTEXT_WARN: f64 = 0.8;

/// Percent of a plan's limit from which it shows in red, as on the Usage page.
const LIMIT_WARN: f64 = 90.0;

/// "12k", "1.2M" (`tokenCount`).
pub fn token_count(tokens: f64) -> String {
    if tokens >= 1_000_000.0 {
        format!("{:.1}M", tokens / 1_000_000.0)
    } else if tokens >= 1000.0 {
        format!("{}k", (tokens / 1000.0).round())
    } else {
        format!("{}", tokens.round())
    }
}

/// "$1.20", "<$0.01" (`money`).
pub fn money(usd: f64) -> String {
    if usd > 0.0 && usd < 0.005 {
        "<$0.01".into()
    } else if usd >= 100.0 {
        format!("${usd:.0}")
    } else {
        format!("${usd:.2}")
    }
}

fn share_of(context: &ContextUsage) -> Option<f64> {
    context.window_tokens.filter(|window| window.0 > 0.0).map(|window| (context.used_tokens.0 / window.0).min(1.0))
}

fn context_of(s: &State) -> Option<&ContextUsage> {
    s.data.thread.as_ref()?.context.as_ref()
}

/// The plan that the open chat runs on, and its model.
fn plan_of(s: &State) -> Option<(&PlanUsage, &str)> {
    let choice = s.data.thread.as_ref()?.model.as_ref().or_else(|| crate::app::inherited_model(s))?;
    let plan = s.data.plan_usage.as_ref()?.iter().find(|plan| plan.credential_id == choice.credential_id)?;
    Some((plan, &choice.model))
}

/// The limit that the ring shows (`ringWindow`): the weekly one for all models, else the one that
/// names the model, such as "Gemini, Weekly". A plan with no weekly limit shows its first one.
fn ring_window<'a>(windows: &'a [UsageWindow], model: &str) -> Option<&'a UsageWindow> {
    let model = model.to_lowercase();
    let weekly = || windows.iter().filter(|window| window.label.contains("Weekly"));
    let names = |window: &&UsageWindow| {
        window.label.to_lowercase().split([',', ' ']).any(|word| !word.is_empty() && model.contains(word))
    };
    weekly()
        .find(|window| window.label == "Weekly")
        .or_else(|| weekly().find(names))
        .or_else(|| weekly().next())
        .or_else(|| windows.first())
}

/// From 0 to 100. A reading from before the reset says nothing about the new week.
fn used_percent(window: &UsageWindow) -> f64 {
    if window.resets_at.is_some_and(|at| at.0 <= crate::app::now_ms()) { 0.0 } else { window.used_percent.0 }
}

/// "Weekly limit"; OpenRouter's "Key limit" has the word already.
fn limit_name(window: &UsageWindow) -> String {
    if window.label.contains("limit") { window.label.clone() } else { format!("{} limit", window.label) }
}

/// A project chat has nothing to compact: each message starts a new session.
fn compacts(s: &State) -> bool {
    let orchestrator = s.data.thread.as_ref().is_some_and(|thread| thread.kind == ThreadKind::Orchestrator);
    !orchestrator || crate::app::conversation_on_show(s).is_some()
}

/// The send button: a 32px ink circle with an up arrow (`.send-button`), dimmed while empty.
pub fn send_button(p: &Palette, enabled: bool) -> El {
    let (fill, ink) = if enabled { (p.primary.c(), p.on_primary.c()) } else { (p.track.c(), p.ink3.c()) };
    el().size(32.0, 32.0).radius(tokens::RADIUS_PILL).fill(fill).center().child(icon(&icons::ARROW_UP_W24, 16.0, ink))
}

/// Whether the open thread has a workspace, where `!` runs a command.
fn has_workspace(s: &State) -> bool {
    s.data.thread.as_ref().is_some_and(|thread| thread.kind == ThreadKind::Worker && thread.folder.is_none())
}

/// Everything a message can take with it: files, skills, resources, and which tools are on.
fn plus_menu(s: &mut State, tx: &mut Tx) {
    let worker = has_workspace(s);
    let folder = crate::folders::offers(s).then(|| PopupItem::new("folder", "Work in a folder on this Mac"));
    let menu = PopupMenu::new().item(PopupItem::new("files", "Files or images"));
    let menu = if s.route == Route::Home {
        menu.items(folder)
    } else {
        menu.items([
            PopupItem::new("skills", "Skills and commands").badge("/"),
            PopupItem::new("resources", "Files and resources").badge("@"),
        ])
        .items(worker.then(|| PopupItem::new("shell", "Run a command").badge("!")))
        .items(folder)
        .separator()
        .item(PopupItem::new("tools", "Tools and connections"))
    };
    let right = s.right;
    tx.popup_menu(menu, s.at("composer-attach"), move |s: &mut State, picked, tx| {
        on_side(s, right, |s| match picked {
            Some("files") => pick_files(s, tx),
            Some("folder") => crate::folders::pick(tx),
            Some("skills") => start(s, tx, "/"),
            Some("resources") => start(s, tx, "@"),
            Some("shell") => start(s, tx, "!"),
            Some("tools") => s.tools_open = true,
            _ => {}
        });
    });
}

/// Puts the sign that names a command or a resource at the end of the text.
fn start(s: &mut State, tx: &mut Tx, sign: &str) {
    let typed = s.draft.text.trim_end();
    let text = match (typed.is_empty(), sign) {
        (true, _) => sign.to_owned(),
        // A command stands at the start of a message.
        (false, "/" | "!") => format!("{sign}{typed}"),
        (false, _) => format!("{typed} {sign}"),
    };
    s.set_draft(text);
    tx.focus(s.at("composer"), false);
}

fn plus(s: &State, p: &Palette) -> El {
    el().size(32.0, 32.0)
        .center()
        .radius(tokens::RADIUS_CONTROL)
        .hover_fill(p.sunken.c())
        .child(icon(&icons::PLUS, 17.0, p.ink2.c()))
        .key(s.at("composer-attach"))
        .on_press(plus_menu)
}

/// `.foot-button`: a word below the message box that opens its choices.
fn foot_button(p: &Palette, content: El) -> El {
    row()
        .h(28.0)
        .px(8.0)
        .items_center()
        .radius(tokens::RADIUS_CONTROL)
        .hover_fill(theme::mix(p.ink, p.sheet, 0.07))
        .child(content)
}

/// A ring for how much of the plan's weekly limit is used; its panel has the numbers
/// (`UsageRing`). A plan with no limit, such as an API key, shows how full the context is, in gray.
fn usage_ring(s: &State, p: &Palette) -> El {
    let plan = plan_of(s);
    let (share, color) = match plan.and_then(|(plan, model)| ring_window(&plan.windows, model)) {
        Some(window) => {
            let used = used_percent(window);
            (used / 100.0, if used >= LIMIT_WARN { p.danger.c() } else { p.signal.c() })
        }
        None if plan.is_some() => (context_of(s).and_then(share_of).unwrap_or(0.0), p.ink3.c()),
        None => (0.0, p.ink3.c()),
    };
    let k = 14.0 / 18.0;
    let width = 2.2 * k;
    let mut shape = Shape::new().stroke_svg(&ring(9.0, 9.0, 7.0, k), width, LineCap::Butt, p.track.c());
    if share > 0.0 {
        let angle = share.min(0.9999) * std::f64::consts::TAU;
        let (x, y) = (9.0 + 7.0 * angle.sin(), 9.0 - 7.0 * angle.cos());
        let large = if angle > std::f64::consts::PI { 1 } else { 0 };
        let (x, y) = (x as f32 * k, y as f32 * k);
        let arc = format!("M{} {}A{} {} 0 {large} 1 {x} {y}", 9.0 * k, 2.0 * k, 7.0 * k, 7.0 * k);
        shape = shape.stroke_svg(&arc, width, LineCap::Butt, color);
    }
    foot_button(p, canvas(shape).size(14.0, 14.0)).key(s.at("usage-ring")).on_press(|s: &mut State| {
        s.usage_open = !s.usage_open;
        if s.usage_open {
            read_plan_usage(s);
        }
    })
}

/// `.usage-panel`: the limits of the plan, context, this chat's cost, and Compact.
pub fn usage_panel(s: &State, p: &Palette) -> Option<El> {
    if !s.usage_open {
        return None;
    }
    let thread = s.data.thread.as_ref()?;
    let style = sans(13.0, 19.5, 400.0);
    let line = |name: String, value: String| {
        row().w_full().gap(12.0).justify_between().child(label(name, style, p.ink2.c()).truncate()).child(label(
            value,
            style,
            p.ink.c(),
        ))
    };
    let context = thread.context.as_ref();
    let used = match context {
        None => "None yet".to_owned(),
        Some(context) => match context.window_tokens {
            Some(window) => format!("{} of {}", token_count(context.used_tokens.0), token_count(window.0)),
            None => token_count(context.used_tokens.0),
        },
    };
    let share = context.and_then(share_of).unwrap_or(0.0);
    let meter = |share: f64, color: Color| {
        el().w_full()
            .h(6.0)
            .radius(tokens::RADIUS_PILL)
            .fill(p.track.c())
            .child(el().w((248.0 * share) as f32).h(6.0).radius(tokens::RADIUS_PILL).fill(color))
    };
    let plan = plan_of(s).map(|(plan, _)| plan);
    let windows = plan.into_iter().flat_map(|plan| plan.windows.iter()).flat_map(|window| {
        let used = used_percent(window);
        let color = if used >= LIMIT_WARN { p.danger.c() } else { p.signal.c() };
        [line(limit_name(window), format!("{}% used", used.round())), meter(used / 100.0, color)]
    });
    let balance = plan
        .and_then(|plan| plan.balance.as_ref())
        .map(|balance| line("Balance".into(), format!("{} left", money(balance.remaining_usd.0))));
    let credits = plan
        .and_then(|plan| plan.credits.flatten())
        .map(|credits| line("Credits".into(), format!("{} left", super::usage::credit_count(credits.0))));
    let container = thread.spend.as_ref().and_then(|spend| spend.container_usd);
    let mut compact = button(p, "Compact", false, 32.0).w_full().mt(4.0).key("usage-compact");
    compact = if context.is_some() {
        compact.on_press(|s: &mut State| {
            s.usage_open = false;
            send_text(s, "/compact".into(), Vec::new());
        })
    } else {
        compact.opacity(0.5)
    };
    let panel = col()
        .w(280.0)
        .py(14.0)
        .px(16.0)
        .gap(10.0)
        .radius(tokens::RADIUS_CARD)
        .fill(p.raised.c())
        .children(windows)
        .child(line("Context used".into(), used))
        .child(meter(share, p.ink3.c()))
        .child(
            row()
                .w_full()
                .justify_between()
                .items_center()
                .child(label("What fills it", style, p.ink3.c()))
                .child(icon(&icons::CHEVRON_RIGHT_W24, 12.0, p.ink3.c()))
                .key("usage-inspect")
                .on_press(|s: &mut State| {
                    s.usage_open = false;
                    crate::inspector::toggle(s);
                }),
        )
        .child(line("This chat".into(), money(thread.spend.as_ref().map_or(0.0, |spend| spend.cost_usd.0))))
        .children(container.map(|usd| line("Its container".into(), money(usd.0))))
        .children(balance)
        .children(credits)
        .children(compacts(s).then_some(compact));
    Some(
        elevate(panel, p.group)
            .anchored(s.at("usage-ring"), Side::Top, Align::End, 6.0)
            .modal(true, |s: &mut State| s.usage_open = false)
            .key("usage-panel"),
    )
}

/// `.composer-almost-full`: the one time the context asks for attention by itself.
fn almost_full(s: &State, p: &Palette) -> Option<El> {
    context_of(s).and_then(share_of).filter(|share| *share >= CONTEXT_WARN && compacts(s))?;
    let style = sans(tokens::TYPE_META, 18.75, 400.0);
    Some(
        row()
            .pl(8.0)
            .gap(4.0)
            .shrink()
            .min_w(0.0)
            .child(label("Context is almost full.", style, p.ink3.c()).shrink().truncate())
            .child(
                super::parts::underlined("Compact now", style, p.signal.c())
                    .key("compact-now")
                    .on_press(|s: &mut State| send_text(s, "/compact".into(), Vec::new())),
            ),
    )
}

/// `.composer-foot`: a problem at the left, the chat's settings at the right.
fn foot(s: &State, p: &Palette) -> El {
    let mut foot = row().w_full().min_h(28.0).flex_wrap().mt(6.0).px(8.0).gap(2.0).items_center();
    if let Some(reason) = &s.send_error {
        foot = foot.child(
            label(reason.as_str(), sans(tokens::TYPE_META, 18.75, 400.0), p.danger.c()).pl(8.0).shrink().truncate(),
        );
    }
    let typed = s.draft.text.trim_start();
    let in_shell = has_workspace(s) && typed.starts_with('!') && !typed.starts_with("![");
    if s.send_error.is_none() && !in_shell {
        foot = foot.children(almost_full(s, p));
    }
    if s.send_error.is_none() && in_shell {
        let hint = "Runs in the workspace. The agent sees the output.";
        foot = foot.child(label(hint, sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()).pl(8.0).shrink().truncate());
    }
    foot = foot.child(el().grow(1.0));
    if s.route == Route::Home {
        return foot.child(home_model_picker(s, p));
    }
    if s.data.thread.is_none() && !crate::first::waits(s) {
        return foot;
    }
    foot.child(model_picker(s, p)).child(usage_ring(s, p))
}

/// `.dictate-button`: starts voice input.
fn mic(p: &Palette) -> El {
    el().size(32.0, 32.0)
        .center()
        .radius(tokens::RADIUS_PILL)
        .hover_fill(p.sunken.c())
        .child(icon(&icons::MIC, 16.0, p.ink3.c()))
        .key("voice-mic")
        .on_press(start_voice)
}

/// One bar of the meter and the gap after it (`VoiceInput.ts`).
const BAR: f32 = 3.0;

const BAR_GAP: f32 = 2.0;

/// The bars the message box has room for at its narrowest.
const BARS_SHOWN: usize = METER_BARS / 2;

/// `.voice-bar`: takes the place of the text while the microphone records. Cancel, the
/// level meter with the newest bar at the right, the time, and Done.
fn voice_bar(s: &State, p: &Palette) -> El {
    let (levels, seconds): (&[f32], u64) = match &s.voice {
        Voice::Recording(recording, levels, _) => (levels, recording.seconds()),
        _ => (&[], 0),
    };
    let hearing = matches!(s.voice, Voice::Hearing);
    let cancel = el()
        .size(32.0, 32.0)
        .center()
        .radius(tokens::RADIUS_CONTROL)
        .hover_fill(p.sunken.c())
        .child(icon(&icons::CLOSE, 16.0, p.ink2.c()))
        .key("voice-cancel")
        .on_press(cancel_voice);
    let shown = &levels[levels.len().saturating_sub(BARS_SHOWN)..];
    let bars = shown.iter().map(|level| el().w(BAR).h((level * 32.0).max(BAR)).radius(BAR / 2.0).fill(p.ink2.c()));
    let meter = row()
        .grow(1.0)
        .flex_basis(0.0)
        .min_w(0.0)
        .h(32.0)
        .gap(BAR_GAP)
        .items_center()
        .justify_end()
        .clip_x()
        .children(bars);
    let status =
        if hearing { "Writing your words".to_owned() } else { format!("{}:{:02}", seconds / 60, seconds % 60) };
    let act = if hearing {
        el().size(32.0, 32.0).center().child(spinner(16.0, p, p.ink3.c()))
    } else {
        el().size(32.0, 32.0)
            .radius(tokens::RADIUS_PILL)
            .fill(p.ink.c())
            .center()
            .child(icon(&icons::CHECK_W24, 16.0, p.sheet.c()))
            .key("voice-done")
            .on_press(finish_voice)
    };
    row()
        .w_full()
        .min_h(32.0)
        .gap(10.0)
        .items_center()
        .child(cancel)
        .child(meter)
        .child(label(status, sans(13.0, 16.0, 400.0), p.ink3.c()))
        .child(act)
}

/// `.composer` over `.composer-foot`. Return sends; Shift+Return starts a new line.
pub fn composer(s: &State, p: &Palette, placeholder: &str) -> El {
    let suggestion = crate::layer::suggested(s);
    let placeholder = suggestion.unwrap_or(placeholder);
    let right = s.right;
    let input = text_input(&s.draft, sans(tokens::TYPE_PROSE, 23.25, 400.0))
        .key(s.at("composer"))
        .label(placeholder)
        .py(5.0)
        .px(4.0)
        .placeholder(placeholder, p.ink3.c())
        .color(p.ink.c())
        .on_edit(move |s: &mut State| {
            crate::app::warm_thread(s);
            &mut s.side(right).draft
        })
        .on_key_preview(move |s: &mut State, ev, tx| on_side(s, right, |s| in_box(s, ev, tx)))
        .on_input_paste(move |s: &mut State, pasted, _| on_side(s, right, |s| stage_pasted(s, pasted.text())))
        .on_submit(move |s: &mut State, _| on_side(s, right, send));
    let input = scrolling_field(s.at("composer-scroll"), 230.0, input).grow(1.0).flex_basis(0.0).min_w(0.0);
    let empty = s.draft.text.trim().is_empty() && s.staged.is_empty();
    let working = s.settled && s.data.thread.as_ref().is_some_and(|thread| thread.state == ThreadState::Working);
    let act = if working && empty {
        let square = el().size(11.0, 11.0).radius(2.5).fill(p.sheet.c());
        el().size(32.0, 32.0)
            .radius(tokens::RADIUS_PILL)
            .fill(p.ink.c())
            .center()
            .child(square)
            .key("stop")
            .on_press(stop_thread)
    } else {
        send_button(p, !empty).key("send").on_press(|s: &mut State| send(s))
    };
    let tab = suggestion.map(|_| {
        el().h(24.0)
            .px(7.0)
            .mb(4.0)
            .center()
            .radius(tokens::RADIUS_SMALL)
            .fill(p.sunken.c())
            .child(label("Tab", sans(tokens::TYPE_MICRO, 14.0, 500.0), p.ink3.c()))
            .key("suggested")
            .on_press(|s: &mut State, tx: &mut Tx| {
                crate::layer::take_suggestion(s, tx);
            })
    });
    let line = if matches!(s.voice, Voice::Idle) {
        row()
            .w_full()
            .min_h(32.0)
            .gap(6.0)
            .items_end()
            .child(plus(s, p))
            .child(input)
            .children(tab)
            .children(hears(s).then(|| mic(p)))
            .child(act)
    } else {
        voice_bar(s, p)
    };
    let card = elevate(
        col()
            .w_full()
            .padding(10.0)
            .gap(10.0)
            .radius(tokens::RADIUS_COMPOSER)
            .fill(p.raised.c())
            .role(TEXT_BOX)
            .children(super::slash::view(s, p))
            .children(s.answering.as_ref().map(|answering| answering_card(p, answering)))
            .children(super::folders::chip(s, p))
            .children((!s.staged.is_empty()).then(|| staged_files(s, p)))
            // Its key keeps the focus in the text while the list over it comes and goes.
            .child(line.key("composer-line").role(TEXT_BOX)),
        p.composer,
    )
    .key(s.at("composer-box"));
    col().w_full().child(card).child(foot(s, p))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A long text scrolls inside the message box, also one line with no spaces.
    #[test]
    fn a_long_text_stays_in_the_box() {
        let (lines, one_line) = ("line of a command\n".repeat(40), "nospaces".repeat(200));
        for (text, scrolls) in [("One line", false), (lines.as_str(), true), (one_line.as_str(), true)] {
            let mut s = State::default();
            s.set_draft(text.to_owned());
            let view = |s: &State, _: &mut rune::Cx<State>| {
                col().w_full().h_full().justify_end().child(composer(s, &tokens::LIGHT, "Message"))
            };
            let mut app = rune::Runtime::new(s, view, (500.0, 600.0), rune::Env::new(true, 1.0));
            for _ in 0..10 {
                app.frame(1.0 / 60.0);
            }
            let place = |key: &str| {
                let all = app.elements();
                all.iter().find(|at| at.key.as_deref() == Some(key)).expect("it is there").rect
            };
            let ([_, top, _, height], [_, box_top, _, box_height]) = (place("composer-scroll"), place("composer-box"));
            assert!(top >= box_top && top + height <= box_top + box_height, "the text area is in the box");
            assert!(height <= 230.0, "{height}");
            let [.., text_height] = place("composer");
            assert_eq!(text_height > height + 1.0, scrolls, "{text_height} in {height}");
        }
    }
}
