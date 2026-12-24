//! What a small model may decide in place of an agent, and the trial of it (`Trials.ts`).

use crate::app::{State, Update, run_job};
use crate::generated::contract::{
    JudgeTrial, JudgeTrialPayload, SetTrial, SetTrialPayload, Trial, TrialMode, TrialPart, TrialRight,
};

/// Turns a part off, on trial or on.
pub fn pick(s: &mut State, part: TrialPart, mode: TrialMode) {
    s.trials_failed = false;
    run_job(s, move |client| Update::Trials(client.call::<SetTrial>(&SetTrialPayload { part, mode }).ok()));
}

/// Says which answer of an open case was right.
pub fn judge(s: &mut State, key: String, right: TrialRight) {
    s.trials_failed = false;
    run_job(s, move |client| {
        Update::Trials(client.call::<JudgeTrial>(&JudgeTrialPayload { key: key.clone(), right }).ok())
    });
}

pub fn saved(s: &mut State, trials: Option<Vec<Trial>>) {
    match trials {
        Some(trials) => s.data.trials = trials,
        None => s.trials_failed = true,
    }
}
