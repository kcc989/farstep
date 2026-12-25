//! Reply: the next message answers one message of the chat. That one shows in the message box
//! and over the sent message, and the server keeps the link (`answeringCard` and `answeredLine`
//! in `ThreadPage.ts`, `ReplyTo` in the contract).

use rune::Tx;

use crate::app::State;
use crate::generated::contract::{Attachment, ReplyTo};

/// The message that the draft answers: its entry, and its start in plain words.
#[derive(Debug, Clone, PartialEq)]
pub struct Answering {
    pub id: String,
    pub text: String,
}

impl Answering {
    pub fn to(id: &str, text: &str, attachments: &[Attachment]) -> Self {
        let words = snippet(text);
        let names = || attachments.iter().map(|file| file.name.as_str()).collect::<Vec<_>>().join(", ");
        Self { id: id.to_owned(), text: if words.is_empty() { names() } else { words } }
    }

    /// The same message for the message box again, when it is in this chat.
    pub fn again(reply: Option<&ReplyTo>) -> Option<Self> {
        let reply = reply?;
        Some(Self::to(reply.id.as_ref()?, &reply.text, &[]))
    }
}

/// The most characters of a message that `snippet` keeps.
const SNIPPET: usize = 300;

/// The start of a message on one line, without its Markdown marks (`snippetOf`).
pub fn snippet(text: &str) -> String {
    let lines = text.lines().map(str::trim_start).filter(|line| !line.starts_with("```")).map(|line| {
        let heading = line.trim_start_matches('#');
        let line = if heading.starts_with(' ') { heading } else { line };
        let line = crate::memory::unlinked(line.strip_prefix('>').unwrap_or(line).trim_start());
        upright(&line.replace("**", "").replace('`', ""))
    });
    let words = lines.collect::<Vec<_>>().join(" ");
    words.split_whitespace().collect::<Vec<_>>().join(" ").chars().take(SNIPPET).collect()
}

/// `*words*` without their marks. A star in `2*3` or `src/*.ts` stays.
fn upright(line: &str) -> String {
    let in_word = |c: Option<char>| c.is_some_and(|c| c.is_ascii_alphanumeric() || c == '_');
    let blank = |c: Option<char>| c.is_none_or(char::is_whitespace);
    let mut out = String::new();
    let mut rest = line;
    while let Some(open) = rest.find('*') {
        let (before, after) = (&rest[..open], &rest[open + 1..]);
        out.push_str(before);
        let words = after.find('*').map(|close| (&after[..close], &after[close + 1..])).filter(|(words, tail)| {
            !in_word(out.chars().last())
                && !blank(words.chars().next())
                && !blank(words.chars().last())
                && !in_word(tail.chars().next())
        });
        match words {
            Some((words, tail)) => {
                out.push_str(words);
                rest = tail;
            }
            None => {
                out.push('*');
                rest = after;
            }
        }
    }
    out + rest
}

/// The next message answers this one. The text that is typed stays.
pub fn start(s: &mut State, tx: &mut Tx, answering: Answering) {
    s.answering = Some(answering);
    tx.focus(s.at("composer"), false);
}

/// Goes to a message of the chat on show.
pub fn show(s: &State, tx: &mut Tx, id: &str) {
    tx.scroll_center_in(s.at("thread-scroll"), format!("msg-{id}"));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_snippet_has_no_marks() {
        let text = "## Done\n\nThe **test** is on `main`, see [PR 313](https://x.y/313).\n\n- One\n2. Two\n> Three";
        assert_eq!(snippet(text), "Done The test is on main, see PR 313. One Two Three");
        let stars = "It is *Waiting on you*, not 2*3*4 or src/*.ts";
        assert_eq!(snippet(stars), "It is Waiting on you, not 2*3*4 or src/*.ts");
        assert_eq!(snippet("```ts\nlet a;\n```\nafter"), "let a; after");
        assert_eq!(snippet(&"é ".repeat(400)).chars().count(), SNIPPET);
    }
}
