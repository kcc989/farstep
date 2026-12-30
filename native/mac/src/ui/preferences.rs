//! Settings > Preferences (`Preferences.ts`): what every agent should know about the owner, how
//! agents answer, and the start of the general memory. It saves by itself.

use super::parts::Words as _;
use rune::{El, TextEdit, col, el, row, text_input};

use super::flat::{bad, field, input, line, note, page, rows, section, segments, share, soft_button, text_link};
use super::parts::{TEXT_BOX, elevate, icon, label, link};
use super::{look, memory};
use crate::app::{PREFERENCES_LIMIT, Route, State};
use crate::generated::contract::ResponseStyle;
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::memory::topic_of;
use crate::theme::sans;

/// `STYLE_LABEL`, in `ResponseStyle.literals` order.
const STYLES: [(ResponseStyle, &str); 4] = [
    (ResponseStyle::Normal, "Normal"),
    (ResponseStyle::Concise, "Concise"),
    (ResponseStyle::Explanatory, "Explanatory"),
    (ResponseStyle::Formal, "Formal"),
];

fn name_of(style: ResponseStyle) -> &'static str {
    STYLES.iter().find(|(known, _)| *known == style).map_or("", |(_, name)| name)
}

/// `STARTERS`: lines to start from, for the person who does not know what to write.
const STARTERS: [&str; 4] =
    ["I write TypeScript", "Use simple English", "Show me the plan first", "Keep pull requests small"];

/// Topics that show before "See all memory" (`SUMMARY_LIMIT`).
const TOPICS: usize = 4;

/// `SAMPLE`: the same answer in each style, so that the choice shows what it does.
fn sample(style: ResponseStyle) -> &'static str {
    match style {
        ResponseStyle::Normal => {
            "The build ran out of memory while it bundled the docs site. I raised the limit to 8 GB and started the \
             deploy again. It passed."
        }
        ResponseStyle::Concise => "Out of memory in the docs build. Raised the limit to 8 GB. The deploy passed.",
        ResponseStyle::Explanatory => {
            "The build ran out of memory while it bundled the docs site. Bundlers keep every page in memory at once, \
             and the docs doubled last week. I raised the limit to 8 GB, because splitting the build would take \
             longer than it saves. The deploy passed."
        }
        ResponseStyle::Formal => {
            "The deployment failed because the build exceeded its memory limit while bundling the documentation \
             site. I have increased the limit to 8 GB and repeated the deployment, which completed successfully."
        }
    }
}

fn starter(p: &Palette, text: &'static str) -> El {
    row()
        .key(format!("starter-{text}"))
        .h(30.0)
        .px(12.0)
        .gap(6.0)
        .items_center()
        .radius(tokens::RADIUS_PILL)
        .fill(p.bubble.c())
        .hover_fill(p.side_selected.c())
        .child(icon(&icons::PLUS, 12.0, p.ink2.c()))
        .child(label(text, sans(13.0, 19.5, 400.0), p.ink2.c()))
        .on_press(move |s: &mut State| {
            let now = s.pref_text.text.trim_end();
            let gap = if now.is_empty() { "" } else { "\n" };
            s.pref_text = TextEdit::new(format!("{now}{gap}{text}."));
        })
}

fn about(s: &State, p: &Palette) -> El {
    let field = row()
        .role(TEXT_BOX)
        .w_full()
        .min_h(110.0)
        .py(10.0)
        .px(12.0)
        .radius(tokens::RADIUS_BUTTON)
        .fill(p.sunken.c())
        .border(1.0, p.line.c())
        .child(
            text_input(&s.pref_text, sans(14.0, 21.0, 400.0))
                .key("preferences-about")
                .label("About you")
                .placeholder("Your role, how you like answers, rules to follow", p.ink3.c())
                .color(p.ink.c())
                .on_edit(|s: &mut State| &mut s.pref_text)
                .grow(1.0),
        );
    let unused = STARTERS.into_iter().filter(|text| !s.pref_text.text.contains(text)).map(|text| starter(p, text));
    section(p, "About you", None, [field, row().w_full().pt(10.0).gap(8.0).flex_wrap().children(unused)])
}

fn answers(s: &State, p: &Palette) -> El {
    let shown = s.pref_preview.unwrap_or(s.pref_style);
    let name = name_of(shown);
    let ask = row().w_full().justify_end().child(
        row().py(8.0).px(14.0).radius(tokens::RADIUS_COMPOSER).fill(look::bubble(s, p)).child(label(
            "Why did the deploy fail?",
            sans(14.0, 21.0, 400.0),
            p.ink.c(),
        )),
    );
    let answer = row().w_full().max_w(560.0).child(
        label(sample(shown), sans(tokens::TYPE_PROSE, 24.8, 400.0), p.ink.c())
            .wraps()
            .grow(1.0)
            .flex_basis(0.0)
            .min_w(0.0),
    );
    // As tall as the longest answer, so nothing below it moves.
    let card = elevate(
        col().w_full().min_h(244.0).mt(12.0).padding(18.0).gap(14.0).radius(tokens::RADIUS_CARD).fill(p.raised.c()),
        p.group,
    )
    .child(ask)
    .child(answer)
    .child(el().grow(1.0))
    .child(if shown == s.pref_style {
        note(p, "Agents use this style.")
    } else {
        soft_button(p, &format!("Use {name}")).key("use-style").on_press(move |s: &mut State| {
            s.pref_style = shown;
            s.pref_preview = None;
        })
    });
    // A click only shows the style's sample: a look at a style must not change how agents answer.
    let pick = segments(p, &STYLES, Some(shown), |s, style| s.pref_preview = Some(style));
    section(p, "How agents answer", None, [row().w_full().child(pick), card])
}

/// The zone agents use for dates and schedules, and who their commits are by.
fn details(s: &State, p: &Palette) -> El {
    let device = jiff::tz::TimeZone::system().iana_name().unwrap_or("UTC").to_owned();
    let zone = input(p, "pref-zone", "Time zone", &s.pref_zone, false, &format!("Same as this Mac ({device})"))
        .on_edit(|s: &mut State| &mut s.pref_zone);
    let name = input(p, "pref-commit-name", "Commit author", &s.pref_commit_name, false, "Farstep")
        .on_edit(|s: &mut State| &mut s.pref_commit_name);
    let email =
        input(p, "pref-commit-email", "Commit email", &s.pref_commit_email, false, "farstep@users.noreply.github.com")
            .on_edit(|s: &mut State| &mut s.pref_commit_email);
    let commit = row().w_full().pt(12.0).gap(16.0).child(share(field(p, "Commit author", name))).child(share(field(
        p,
        "Commit email",
        email,
    )));
    let about = "Agents use your time zone for dates and scheduled tasks, and make commits as this author.";
    section(p, "Time and commits", None, [field(p, "Time zone", zone), commit, note(p, about).mt(8.0)])
}

/// What the last save did.
fn saved(s: &State, p: &Palette) -> El {
    if s.data.loaded && s.data.preferences.is_none() {
        return super::failed::load(p, "Your preferences did not load");
    }
    if s.pref_text.text.chars().count() > PREFERENCES_LIMIT {
        return bad(p, format!("Not saved. Keep it under {PREFERENCES_LIMIT} characters."));
    }
    match &s.pref_notice {
        Some(Err(reason)) => bad(p, reason),
        _ if s.pref_preview.is_some_and(|shown| shown != s.pref_style) => {
            note(p, format!("This is a preview. Agents still use {}.", name_of(s.pref_style)))
        }
        Some(Ok(())) => {
            row().gap(6.0).items_center().child(icon(&icons::CHECK_W2, 14.0, p.ink3.c())).child(note(p, "Saved"))
        }
        None => note(p, "Changes save by themselves."),
    }
}

fn remembers(s: &State, p: &Palette) -> El {
    let topics: Vec<_> = s
        .data
        .general_memory
        .iter()
        .map(|file| (file.path.clone(), topic_of(&file.path, &file.content)))
        .filter(|(_, topic)| !topic.is_index)
        .collect();
    let none = topics.is_empty();
    let lines = topics.into_iter().take(TOPICS).map(|(path, topic)| {
        let open = icon(&icons::CHEVRON_RIGHT_W2, 14.0, p.ink3.c());
        link(line(p, None, &topic.title, &topic.description, [open]), Route::Memory).key(format!("topic-{path}"))
    });
    let review = (!s.data.pending.is_empty()).then(|| col().w_full().pb(10.0).child(memory::review(s, p)));
    let all = link(
        row().py(8.0).child(text_link(p, if none { "Add something to remember" } else { "See all memory" })),
        Route::Memory,
    );
    section(
        p,
        "What Farstep remembers",
        None,
        review.into_iter().chain([rows(p, lines), row().w_full().child(all.key("all-memory"))]),
    )
}

pub fn view(s: &State, p: &Palette) -> El {
    page("preferences-page", [about(s, p), answers(s, p), details(s, p), saved(s, p).mt(-14.0), remembers(s, p)])
}
