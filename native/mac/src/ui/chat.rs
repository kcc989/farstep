//! The project chat (`ThreadPage.ts` for the orchestrator, `Chat.ts`): replies with the
//! threads they started hanging under them, the composer, and the Threads rail.

use rune::{El, col, el, row};

use super::parts::{
    activity_line, composer, icon, icon_button, label, link, spinner, underlined, user_message, waiting_messages,
};
use super::prose::{live_prose, prose};
use crate::app::{Route, State};
use crate::generated::contract::{Attachment, Entry, EntryMessageDirection, ThreadState, ThreadSummary, WorkerReport};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::reveal::{shown, steady_id, writing};
use crate::theme::sans;
use crate::web::steps_live;

/// A thread row under a message.
struct Link {
    thread_id: String,
    title: String,
}

/// The project chat as people read it (`chatItemsOf`).
enum Item {
    User(String, Vec<Attachment>),
    Agent(String, Vec<Link>),
    FromThread { thread_id: String, title: String, text: String, report: Option<WorkerReport> },
    Threads(Vec<Link>),
    Notice(String),
}

fn items_of(entries: &[Entry]) -> Vec<Item> {
    let mut items: Vec<Item> = Vec::new();
    let hang = |items: &mut Vec<Item>, link: Link| match items.last_mut() {
        Some(Item::Agent(_, links) | Item::Threads(links)) => {
            if !links.iter().any(|known| known.thread_id == link.thread_id) {
                links.push(link);
            }
        }
        _ => items.push(Item::Threads(vec![link])),
    };
    for entry in entries {
        match entry {
            Entry::User { text, attachments, .. } => {
                items.push(Item::User(text.clone(), attachments.clone().unwrap_or_default()))
            }
            Entry::Assistant { text, .. } => {
                let held = match items.last() {
                    Some(Item::Threads(_)) => match items.pop() {
                        Some(Item::Threads(links)) => links,
                        _ => Vec::new(),
                    },
                    _ => Vec::new(),
                };
                items.push(Item::Agent(text.clone(), held));
            }
            Entry::Routed { thread_id, title, .. } => {
                hang(&mut items, Link { thread_id: thread_id.clone(), title: title.clone() })
            }
            Entry::Report { thread_id, report, .. } => items.push(Item::FromThread {
                thread_id: thread_id.clone(),
                title: String::new(),
                text: report.failure_cause.clone().unwrap_or_else(|| report.summary.clone()),
                report: Some(report.clone()),
            }),
            Entry::Message { direction, thread_id, title, text, .. } => match direction {
                EntryMessageDirection::In => items.push(Item::FromThread {
                    thread_id: thread_id.clone(),
                    title: title.clone(),
                    text: text.clone(),
                    report: None,
                }),
                EntryMessageDirection::Out => {
                    hang(&mut items, Link { thread_id: thread_id.clone(), title: title.clone() })
                }
            },
            Entry::Notice { text, .. } => items.push(Item::Notice(text.clone())),
            _ => {}
        }
    }
    items
}

pub fn view(s: &State, p: &Palette, _dark: bool) -> El {
    if crate::app::conversation_on_show(s).is_some() {
        return super::thread::conversation(s, p);
    }
    let name = s.data.project.as_ref().map(|project| project.name.as_str()).unwrap_or("Project");
    col()
        .w_full()
        .h_full()
        .child(header(p, name))
        .child(row().grow(1.0).min_h(0.0).child(main(s, p, name)).child(rail(s, p)))
}

/// `.thread-head`: title, subtitle and the rail tabs, over a hairline.
fn header(p: &Palette, name: &str) -> El {
    let tab = |glyph, text: &str, on: bool| {
        let mut t = row()
            .w(96.0)
            .h(32.0)
            .px(12.0)
            .gap(8.0)
            .items_center()
            .radius(tokens::RADIUS_CONTROL)
            .child(icon(glyph, 15.0, if on { p.ink.c() } else { p.ink3.c() }))
            .child(label(text, sans(13.5, 20.25, 500.0), if on { p.ink.c() } else { p.ink3.c() }));
        if on {
            t = t.fill(p.bubble.c());
        }
        t
    };
    row()
        .h(56.0)
        .pl(24.0)
        .pr(16.0)
        .gap(10.0)
        .items_center()
        .border_sides([0.0, 0.0, 1.0, 0.0], p.line.c())
        .child(label(name, sans(14.0, 21.0, 600.0), p.ink.c()))
        .child(label("Project chat · starts threads and reads their reports", sans(12.5, 18.75, 400.0), p.ink3.c()))
        .child(el().grow(1.0))
        .child(icon_button(p, &icons::SHARE))
        .child(row().ml(6.0).gap(5.0).child(tab(&icons::ORCHESTRATOR, "Threads", true)).child(tab(
            &icons::BOOK,
            "Context",
            false,
        )))
}

fn main(s: &State, p: &Palette, name: &str) -> El {
    let by_id = |id: &str| s.data.threads.iter().find(|thread| thread.id == id);
    let project_id = s.route.project_id().unwrap_or_default().to_owned();
    let open = |thread_id: &str| Route::Thread(project_id.clone(), thread_id.to_owned());
    let row_of = |link_to: &Link| link(thread_row(p, link_to, by_id(&link_to.thread_id)), open(&link_to.thread_id));
    let entries = shown(&s.answer, &s.data.entries);
    let live = writing(&s.answer, &s.data.entries);
    let last = entries.iter().rposition(|entry| matches!(entry, Entry::Assistant { .. }));
    // The answer that is being written is the last one there is.
    let live = live.is_some_and(|id| last.is_some_and(|index| steady_id(&entries[index]) == id));
    let items = items_of(&entries);
    let newest = items.iter().rposition(|item| matches!(item, Item::Agent(..)));
    let activity = match entries.last() {
        _ if live => None,
        Some(Entry::ToolCall { name, .. }) => Some(steps_live(Some(name))),
        _ => Some(steps_live(None)),
    };
    let working = s.data.thread.as_ref().is_some_and(|thread| thread.state == ThreadState::Working);
    let transcript = items.into_iter().enumerate().map(|(index, item)| match item {
        Item::User(text, attachments) => user_message(s, p, &text, &attachments),
        Item::Agent(text, links) => {
            let mut message = col().w_full().child(if live && newest == Some(index) {
                live_prose(&text, p)
            } else {
                prose(&text, p)
            });
            if !links.is_empty() {
                message = message.child(col().mt(10.0).children(links.iter().map(row_of)));
            }
            message
        }
        Item::FromThread { thread_id, title, text, report } => {
            let title = by_id(&thread_id).map(|thread| thread.title.clone()).unwrap_or(if title.is_empty() {
                "A thread".into()
            } else {
                title
            });
            let mut message = col()
                .w_full()
                .child(link(from_thread_head(p, &title), open(&thread_id)))
                .child(el().h(4.0))
                .child(prose(&text, p));
            if let Some(report) = report {
                message = message.child(report_meta(p, &report));
            }
            message
        }
        Item::Threads(links) => col().children(links.iter().map(row_of)),
        Item::Notice(text) => label(text, sans(13.0, 19.5, 400.0), p.ink3.c()),
    });

    col()
        .grow(1.0)
        .min_w(0.0)
        .child(
            col()
                .grow(1.0)
                .min_h(0.0)
                .pt(31.0)
                .px(40.0)
                .gap(30.0)
                .children(transcript)
                .children(working.then(|| activity_line(p, activity)))
                .children(waiting_messages(s, p).into_iter().map(|(key, message)| message.key(key))),
        )
        .child(col().pt(40.0).px(40.0).pb(20.0).child(composer(
            s,
            p,
            &format!("Message {name}"),
            "Enter to send · / for commands · @ for resources",
            23.0,
            true,
        )))
}

/// `.thread-curve`: a 14 × 12 quarter round joining a row to the message above.
fn curve(p: &Palette, up: bool) -> El {
    let color = p.ink3.c().alpha(if up { 1.0 } else { 0.45 });
    let base = el().size(14.0, 12.0);
    if up {
        base.mt(10.0).border_sides([1.0, 0.0, 0.0, 1.0], color).corners([10.0, 0.0, 0.0, 0.0])
    } else {
        base.mb(10.0).border_sides([0.0, 0.0, 1.0, 1.0], color).corners([0.0, 0.0, 0.0, 10.0])
    }
}

/// `.thread-row`: curve, bubble mark, title, and a check once the thread is done.
fn thread_row(p: &Palette, link: &Link, thread: Option<&ThreadSummary>) -> El {
    let title = thread.map(|thread| thread.title.as_str()).unwrap_or(&link.title);
    let mut r = row()
        .h(32.0)
        .pl(2.0)
        .items_center()
        .child(curve(p, false))
        .child(el().w(11.0))
        .child(icon(&icons::THREAD, 15.0, p.ink3.c()))
        .child(el().w(7.0))
        .child(label(title, sans(15.0, 22.5, 400.0), p.ink3.c()));
    if let Some(thread) = thread
        && matches!(thread.state, ThreadState::Resolved | ThreadState::ReadyForReview)
    {
        r = r.child(el().w(7.0)).child(icon(&icons::READY, 14.0, p.ink3.c()));
    }
    r
}

/// `.from-thread-head`: the small header over a thread's reply.
fn from_thread_head(p: &Palette, title: &str) -> El {
    row()
        .h(26.0)
        .pl(2.0)
        .items_center()
        .child(curve(p, true))
        .child(el().w(11.0))
        .child(icon(&icons::THREAD, 14.0, p.ink3.c()))
        .child(el().w(7.0))
        .child(label(title, sans(14.0, 21.0, 400.0), p.ink3.c()))
}

/// `.from-thread-meta`: the pull request link and the test count under a report.
fn report_meta(p: &Palette, report: &WorkerReport) -> El {
    let style = sans(12.5, 18.75, 400.0);
    let mut meta = row().mt(8.0).gap(14.0);
    if let Some(url) = &report.pr_url {
        let number = url.rsplit('/').next().unwrap_or("");
        meta = meta.child(underlined(format!("PR #{number}"), style, p.ink2.c()));
    }
    if report.tests_passed.is_some() || report.tests_failed.is_some() {
        let failed = report.tests_failed.map(|n| n.0).unwrap_or(0.0);
        let tests = if failed > 0.0 {
            format!("{failed} failed")
        } else {
            format!("{} passed", report.tests_passed.map(|n| n.0).unwrap_or(0.0))
        };
        meta = meta.child(label(format!("Tests {tests}"), style, p.ink3.c()));
    }
    meta
}

/// `.rail`: who is working now, and the project's standing context.
fn rail(s: &State, p: &Palette) -> El {
    let working: Vec<_> = s.data.threads.iter().filter(|thread| thread.state == ThreadState::Working).collect();
    let section_label = |text: &str| el().mb(6.0).child(label(text, sans(12.5, 18.75, 500.0), p.ink3.c()));
    let mut now = col().child(section_label("Working now"));
    for thread in working {
        now = now.child(
            col()
                .py(12.0)
                .gap(4.0)
                .border_sides([1.0, 0.0, 0.0, 0.0], p.line.c())
                .border_layout()
                .child(row().gap(8.0).items_center().child(spinner(13.0, p, p.ink.c())).child(label(
                    &thread.title,
                    sans(13.5, 20.25, 500.0),
                    p.ink.c(),
                )))
                .child(
                    el().w_full()
                        .h(2.0)
                        .mt(6.0)
                        .mb(2.0)
                        .radius(999.0)
                        .fill(p.line.c())
                        .child(el().w(84.0).h(2.0).radius(999.0).fill(p.ink.c()).absolute(32.0, 0.0)),
                )
                .child(label("Working", sans(12.0, 18.0, 400.0), p.ink3.c())),
        );
    }

    let mut panel = col()
        .w(tokens::RAIL_WIDTH)
        .h_full()
        .pt(20.0)
        .pl(21.0)
        .pr(20.0)
        .gap(22.0)
        .border_sides([0.0, 0.0, 0.0, 1.0], p.line.c());
    panel = panel.child(now);
    if let Some(project) = &s.data.project {
        let rules = project.instructions.lines().filter(|line| !line.trim().is_empty()).count();
        let working_mcp = project
            .mcp
            .iter()
            .filter(|item| item.status == crate::generated::contract::McpConnectionStatus::Active)
            .count();
        let plural = |n: usize, one: &str, many: &str| if n == 1 { format!("1 {one}") } else { format!("{n} {many}") };
        let fact = |key: &str, value: String| {
            row()
                .py(8.0)
                .gap(12.0)
                .justify_between()
                .border_sides([0.0, 0.0, 1.0, 0.0], p.line.c())
                .border_layout()
                .child(label(key, sans(13.0, 19.5, 400.0), p.ink3.c()))
                .child(label(value, sans(13.0, 19.5, 400.0), p.ink.c()).shrink().truncate())
        };
        panel = panel.child(
            col()
                .child(section_label("Standing context"))
                .child(fact("Instructions", plural(rules, "rule", "rules")))
                .child(fact("Memory", plural(s.data.memory_files, "file", "files")))
                .child(fact("Repositories", project.repositories.len().to_string()))
                .child(fact(
                    "Environment",
                    if project.environment_id.is_some() { "Default".into() } else { "None".into() },
                ))
                .child(fact(
                    "MCP",
                    if project.mcp.is_empty() {
                        "None".into()
                    } else {
                        format!("{working_mcp} of {} working", project.mcp.len())
                    },
                )),
        );
    }
    panel
}
