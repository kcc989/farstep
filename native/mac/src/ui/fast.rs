//! Settings > Models > Fast decisions (`FastDecisions.ts`): what a small model decides.

use rune::El;

use super::controls::switch;
use super::flat::{bad, line, rows};
use crate::app::State;
use crate::fast;
use crate::generated::contract::FastPart;
use crate::generated::tokens::Palette;

/// Nothing with an older deployment, which does not know the question.
pub fn section(s: &State, p: &Palette) -> Option<El> {
    let now = s.data.fast.as_ref()?;
    let part = |part: FastPart, on: bool, id: &'static str, title: &'static str, sub: &'static str| {
        let flip = switch(p, on).key(id).on_press(move |s: &mut State| fast::set(s, part, !on));
        line(p, None, title, sub, [flip])
    };
    let parts = rows(
        p,
        [
            part(
                FastPart::Routes,
                now.routes,
                "fast-routes",
                "Send clear messages straight to their thread",
                "In a project chat, a small model decides in less than a second where a clear message goes. The project chat answers the rest.",
            ),
            part(
                FastPart::Results,
                now.results,
                "fast-results",
                "Read the result when an agent gives no report",
                "A small model reads the agent's last message. When that is not clear, the thread still asks you.",
            ),
        ],
    );
    let failed = s.fast_failed.then(|| bad(p, "Not saved. Try again."));
    Some(super::flat::section(p, "Fast decisions", None, [parts].into_iter().chain(failed)))
}
