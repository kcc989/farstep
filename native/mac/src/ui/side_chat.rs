//! The side chat of a thread beside its chat (`SideChat.ts`).

use super::parts::Words as _;
use rune::{El, ScrollSpec, col, el, row, text_input};

use super::composer::send_button;
use super::parts::{button, elevate, icon, icon_button, label, scrolling_field, user_message, working_dots};
use super::prose::message_prose;
use crate::app::State;
use crate::beside::on_side;
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::side_chat::{self, MAX_TEXT, Pane, Turn};
use crate::theme::sans;

const META: rune::tok::TextStyle = sans(tokens::TYPE_META, 18.75, 400.0);

fn hint(text: &str, p: &Palette) -> El {
    label(text, META, p.ink3.c())
}

fn head(s: &State, p: &Palette, clears: bool) -> El {
    let names = col()
        .grow(1.0)
        .flex_basis(0.0)
        .min_w(0.0)
        .child(label("Side chat", sans(14.0, 20.0, 500.0), p.ink.c()).truncate())
        .child(hint("Reads the code, changes nothing", p).truncate());
    let clear = clears.then(|| {
        button(p, "Clear", false, 32.0)
            .help("Start again with an empty side chat")
            .key(s.at("side-chat-clear"))
            .on_press(side_chat::clear)
    });
    row()
        .w_full()
        .py(10.0)
        .pl(16.0)
        .pr(10.0)
        .gap(8.0)
        .items_center()
        .border_sides([0.0, 0.0, 1.0, 0.0], p.line.c())
        .border_layout()
        .child(icon(&icons::CHAT, 16.0, p.ink2.c()))
        .child(names)
        .children(clear)
        .child(
            icon_button(p, &icons::CLOSE)
                .help("Close side chat")
                .key(s.at("side-chat-close"))
                .on_press(side_chat::close),
        )
}

fn looked(s: &State, p: &Palette, looks: &[String], at: usize, open: bool) -> El {
    let count =
        if looks.len() == 1 { "Looked at 1 thing".to_owned() } else { format!("Looked at {} things", looks.len()) };
    let glyph = if open { &icons::CHEVRON_DOWN } else { &icons::CHEVRON_RIGHT };
    let line = row()
        .gap(6.0)
        .items_center()
        .child(icon(glyph, 13.0, p.ink3.c()))
        .child(hint(&count, p))
        .key(s.at(&format!("side-looked-{at}")))
        .on_press(move |s: &mut State| {
            if let Some(pane) = &mut s.side_chat {
                pane.open = if pane.open == Some(at) { None } else { Some(at) };
            }
        });
    col()
        .w_full()
        .gap(6.0)
        .child(row().w_full().child(line))
        .children(open.then(|| col().w_full().pl(19.0).children(looks.iter().map(|look| hint(look, p).wraps()))))
}

fn answer(s: &State, p: &Palette, pane: &Pane, turn: &Turn, at: usize, sends: bool) -> El {
    let looks = turn.looked.as_deref().filter(|looks| !looks.is_empty());
    let send = (sends && turn.looked.is_some()).then(|| {
        if turn.sent {
            return row()
                .gap(6.0)
                .items_center()
                .child(icon(&icons::CHECK, 14.0, p.ink3.c()))
                .child(hint("The main chat has it", p));
        }
        let send = button(p, "Send to main chat", false, 32.0)
            .help("The agent of this thread gets the question and this answer")
            .key(s.at(&format!("side-send-{at}")));
        if pane.sending { send.opacity(0.45) } else { send.on_press(move |s: &mut State| side_chat::pass_on(s, at)) }
    });
    col()
        .w_full()
        .gap(12.0)
        .children(looks.map(|looks| looked(s, p, looks, at, pane.open == Some(at))))
        .child(message_prose(s, &turn.said.answer, p))
        .children(send.map(|send| row().w_full().child(send)))
}

fn foot(s: &State, p: &Palette, pane: &Pane, busy: bool) -> El {
    let right = s.right;
    let ask = "Why did it change that file?";
    let input = text_input(&pane.draft, sans(tokens::TYPE_PROSE, 23.25, 400.0))
        .key(s.at("side-chat-input"))
        .label("Ask in the side chat")
        .max_len(MAX_TEXT)
        .py(5.0)
        .placeholder(ask, p.ink3.c())
        .color(p.ink.c())
        .on_edit(move |s: &mut State| {
            let s = s.side(right);
            s.side_chat.as_mut().map_or(&mut s.unused_edit, |pane| &mut pane.draft)
        })
        .on_submit(move |s: &mut State, _| on_side(s, right, side_chat::ask));
    let input = scrolling_field(s.at("side-chat-field"), 160.0, input).grow(1.0).flex_basis(0.0).min_w(0.0);
    let ready = !busy && !pane.draft.text.trim().is_empty();
    let send = send_button(p, ready).label("Ask").key(s.at("side-chat-ask")).on_press(side_chat::ask);
    let field = row().w_full().py(8.0).pl(14.0).pr(8.0).gap(8.0).items_end().radius(tokens::RADIUS_COMPOSER);
    el().w_full().px(16.0).pb(16.0).child(elevate(field.fill(p.raised.c()), p.composer).child(input).child(send))
}

pub fn view(s: &State, p: &Palette, pane: &Pane, width: f32) -> El {
    let talk = side_chat::talk(&pane.thread_id);
    let sends = s.data.thread.as_ref().is_some_and(crate::reviews::takes_messages);
    let question =
        |text: &str, at: usize| user_message(s, p, text, &[], None, None).key(s.at(&side_chat::question_key(at)));
    let turns = talk.turns.iter().enumerate().map(|(at, turn)| {
        let said = answer(s, p, pane, turn, at, sends);
        col().w_full().gap(12.0).child(question(&turn.said.question, at)).child(said)
    });
    let waits = talk.asked.as_ref().map(|asked| {
        let reads = row().gap(8.0).items_center().child(working_dots(p.primary.c())).child(label(
            "Reading",
            sans(14.0, 21.0, 400.0),
            p.ink3.c(),
        ));
        col().w_full().gap(12.0).child(question(asked, talk.turns.len())).child(reads)
    });
    let empty = talk.turns.is_empty() && talk.asked.is_none();
    let log = if empty {
        let about = "Ask about the work or the code. The agent of this chat works on, and does not see it.";
        let words = label(about, sans(14.0, 21.0, 400.0), p.ink3.c()).wraps();
        col().w_full().grow(1.0).min_h(0.0).padding(24.0).center().child(col().w_full().max_w(320.0).child(words))
    } else {
        col()
            .key(s.at("side-chat-log"))
            .w_full()
            .grow(1.0)
            .min_h(0.0)
            .scroll(ScrollSpec { stick_bottom: true })
            .child(col().w_full().padding(16.0).gap(28.0).children(turns).children(waits))
    };
    let problem = talk.problem.as_ref().map(|problem| {
        el().w_full().px(16.0).pb(8.0).child(label(problem, sans(13.0, 19.5, 400.0), p.danger.c()).wraps())
    });
    col()
        .key(s.at("side-chat"))
        .w(width)
        .h_full()
        .fill(p.sheet.c())
        .border_sides([0.0, 0.0, 0.0, 1.0], p.line.c())
        .border_layout()
        .child(head(s, p, !talk.turns.is_empty() && talk.asked.is_none()))
        .child(log)
        .children(problem)
        .child(foot(s, p, pane, talk.asked.is_some()))
}
