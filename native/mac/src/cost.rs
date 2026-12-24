//! Settings > Usage: what this Farstep's own resources cost on Cloudflare (`CloudflareCost.ts`).
//! The token form and the calls; the view is `ui/cost.rs`.

use rune::TextEdit;

use crate::app::{State, Update, client, run_job};
use crate::generated::contract::{
    CloudflareCost, ConnectCloudflareCost, ConnectCloudflareCostPayload, DisconnectCloudflareCost, EmptyPayload,
    GetCloudflareCost, GetCloudflareCostPayload,
};
use crate::integrations::error_text;
use crate::rpc::{Client, RpcError};

/// The call that runs now, after a press.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Busy {
    Connect,
    Refresh,
    Disconnect,
}

#[derive(Default)]
pub struct Panel {
    /// `None` until it is read; an error when it could not be.
    pub cost: Option<Result<CloudflareCost, ()>>,
    pub token: TextEdit,
    pub notice: Option<String>,
    pub busy: Option<Busy>,
}

fn ask(client: &Client, refresh: bool) -> Result<CloudflareCost, RpcError> {
    client.call::<GetCloudflareCost>(&GetCloudflareCostPayload { refresh })
}

/// Reads the cost beside the rest of the page: Cloudflare can take seconds to answer. The last
/// answer shows meanwhile.
pub fn read(s: &mut State) {
    if s.cost.cost.is_none() {
        s.cost.cost = ask(&client().kept(), false).ok().map(Ok);
    }
    // The screen loads again: an answer to an earlier press is dropped.
    s.cost.busy = None;
    run_job(s, |client| Update::CostRead(ask(client, false).map_err(drop)));
}

/// `read` for a headless scene, before the first frame.
pub fn read_now(s: &mut State, client: &Client) {
    s.cost.cost = Some(ask(client, false).map_err(drop));
}

/// Runs a press, one at a time.
fn press(
    s: &mut State,
    busy: Busy,
    fault: &'static str,
    call: impl FnOnce(&Client) -> Result<CloudflareCost, RpcError> + Send + 'static,
) {
    if s.cost.busy.is_some() {
        return;
    }
    s.cost.notice = None;
    s.cost.busy = Some(busy);
    run_job(s, move |client| Update::CostChanged(call(client).map_err(|e| error_text(e, fault))));
}

/// Checks the pasted token and keeps it.
pub fn connect(s: &mut State) {
    let token = s.cost.token.text.trim().to_owned();
    if token.is_empty() {
        s.cost.notice = Some("Paste the token first.".into());
        return;
    }
    press(s, Busy::Connect, "Could not check the token. Try again.", |client| {
        client.call::<ConnectCloudflareCost>(&ConnectCloudflareCostPayload { token })?;
        // Read again, so that the kept answer is the new one.
        ask(client, false)
    });
}

/// "Check now": reads the numbers from Cloudflare again.
pub fn refresh(s: &mut State) {
    press(s, Busy::Refresh, "Could not read the usage. Try again.", |client| ask(client, true));
}

pub fn disconnect(s: &mut State) {
    press(s, Busy::Disconnect, "Could not disconnect. Try again.", |client| {
        client.call::<DisconnectCloudflareCost>(&EmptyPayload {})?;
        ask(client, false)
    });
}

pub fn answered(s: &mut State, answer: Result<CloudflareCost, String>) {
    s.cost.busy = None;
    match answer {
        Ok(cost) => {
            s.cost.cost = Some(Ok(cost));
            s.cost.token = TextEdit::default();
        }
        Err(reason) => s.cost.notice = Some(reason),
    }
}
