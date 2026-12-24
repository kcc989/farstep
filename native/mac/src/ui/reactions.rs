//! Emoji on messages (`reactionMenu`, `reactionChips` in `ThreadPage.ts`): the React button
//! with its menu, and the chips under a message.

use std::collections::HashMap;

use rune::{El, PopupItem, PopupMenu, Tx, row};

use super::parts::{label, tool_button};
use crate::app::{State, entry_id, report, thread_on_show};
use crate::generated::contract::{Entry, React, ReactPayload, Reaction, ReactionBy};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::theme::sans;

/// The emoji to pick from (`QUICK_REACTIONS`).
const QUICK: [&str; 6] = ["👍", "👎", "❤️", "🎉", "👀", "✅"];

/// The reactions on each entry that has some, by the entry's id.
pub fn by_id(entries: &[Entry]) -> HashMap<&str, &[Reaction]> {
    entries
        .iter()
        .filter_map(|entry| match entry {
            Entry::User { reactions: Some(all), .. }
            | Entry::Assistant { reactions: Some(all), .. }
            | Entry::Report { reactions: Some(all), .. }
            | Entry::Message { reactions: Some(all), .. } => Some((entry_id(entry), all.as_slice())),
            _ => None,
        })
        .collect()
}

fn is_mine(s: &State, reaction: &Reaction) -> bool {
    reaction.by == ReactionBy::Person
        && reaction.author.as_ref().is_none_or(|author| Some(&author.user_id) == s.data.person_id.as_ref())
}

fn has(s: &State, reactions: &[Reaction], emoji: &str) -> bool {
    reactions.iter().any(|item| item.emoji == emoji && is_mine(s, item))
}

fn react(s: &mut State, entry_id: String, emoji: String, on: bool) {
    let Some(thread_id) = thread_on_show(s) else { return };
    report(s, "Could not save the reaction. Try again.", move |client| {
        client.call::<React>(&ReactPayload { thread_id, entry_id, emoji, on }).map_err(|_| ()).map(|()| None)
    });
}

/// The React button of a message.
pub fn button(s: &State, p: &Palette, id: &str, reactions: &[Reaction]) -> El {
    let key = format!("react-{id}");
    let items = QUICK.map(|emoji| PopupItem::new(emoji, emoji).checked(has(s, reactions, emoji)));
    let (anchor, id) = (key.clone(), id.to_owned());
    tool_button(p, &icons::SMILE, "React").key(key).on_press(move |_: &mut State, tx: &mut Tx| {
        let id = id.clone();
        tx.popup_menu(PopupMenu::new().items(items.clone()), anchor.clone(), move |s: &mut State, picked, _| {
            let Some(emoji) = QUICK.iter().find(|emoji| picked == Some(**emoji)) else { return };
            let on = !by_id(&s.data.entries).get(id.as_str()).is_some_and(|all| has(s, all, emoji));
            react(s, id, (*emoji).to_owned(), on);
        });
    })
}

/// The emoji on a message, `None` without any. A press adds one's own, or takes it off.
pub fn chips(s: &State, p: &Palette, id: &str, reactions: &[Reaction]) -> Option<El> {
    let mut order: Vec<&str> = Vec::new();
    for item in reactions {
        if !order.contains(&item.emoji.as_str()) {
            order.push(&item.emoji);
        }
    }
    let chip = |emoji: &str| {
        let all: Vec<&Reaction> = reactions.iter().filter(|item| item.emoji == emoji).collect();
        let mine = has(s, reactions, emoji);
        let names: Vec<&str> = all
            .iter()
            .map(|item| match (&item.by, &item.author) {
                (ReactionBy::Agent, _) => "Farstep",
                (_, Some(author)) if !is_mine(s, item) => &author.name,
                _ => "You",
            })
            .collect();
        let count =
            (all.len() > 1).then(|| label(all.len().to_string(), sans(tokens::TYPE_META, 18.75, 400.0), p.ink2.c()));
        let (id, picked) = (id.to_owned(), emoji.to_owned());
        row()
            .key(format!("reacted-{id}-{emoji}"))
            .h(26.0)
            .px(8.0)
            .gap(5.0)
            .items_center()
            .radius(tokens::RADIUS_PILL)
            .fill(p.sunken.c())
            .border(1.0, if mine { p.ink3.c() } else { p.line.c() })
            .child(label(emoji, sans(14.0, 21.0, 400.0), p.ink.c()))
            .children(count)
            .help(names.join(", "))
            .on_press(move |s: &mut State| react(s, id.clone(), picked.clone(), !mine))
    };
    (!order.is_empty()).then(|| row().mt(8.0).gap(4.0).flex_wrap().children(order.into_iter().map(chip)))
}
