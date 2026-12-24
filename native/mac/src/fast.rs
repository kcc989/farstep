//! What a small model decides in place of an agent (`FastDecisions.ts`).

use crate::app::{State, Update, run_job};
use crate::generated::contract::{FastDecisions, FastPart, SetFastDecision, SetFastDecisionPayload};

pub fn set(s: &mut State, part: FastPart, on: bool) {
    s.fast_failed = false;
    run_job(s, move |client| Update::Fast(client.call::<SetFastDecision>(&SetFastDecisionPayload { part, on }).ok()));
}

pub fn saved(s: &mut State, fast: Option<FastDecisions>) {
    match fast {
        Some(fast) => s.data.fast = Some(fast),
        None => s.fast_failed = true,
    }
}
