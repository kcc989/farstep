//! What Settings > Models, Account and Team hold and change (`Credentials.ts`, `Account.ts`,
//! `People.ts`, `Organization.ts`). The views are `ui/accounts.rs`, `ui/account.rs` and `ui/team.rs`.

use rune::TextEdit;

use crate::app::{Data, State, Update, navigate, run_job};
use crate::generated::contract::{
    DeleteCredential, DeleteCredentialPayload, DeletePasskey, DeletePasskeyPayload, GetMe, GetTeamSpend, Invite,
    InviteMember, InviteMemberPayload, ListDevices, ListMembers, ListPasskeys, ListTeamCredentials, NewDeviceToken,
    NewDeviceTokenPayload, NewInviteLink, NewInviteLinkPayload, Num, Provider, RemoveMember, RevokeDevice,
    RevokeDevicePayload, Role, SetAgentProjects, SetAgentProjectsPayload, SetMemberRole, SetMemberRolePayload,
    SetTeamLimit, SetTeamLimitPayload, UpdateMe, UpdateMePayload,
};
use crate::integrations::error_text;
use crate::rpc::{Client, RpcError};

/// A place to paste a key or a token: for which sign-in, and whether it is the organization's.
#[derive(Debug, Clone, PartialEq)]
pub struct KeyFor {
    pub provider: Provider,
    /// The credential it replaces; `None` for a new one.
    pub renew: Option<String>,
    pub team: bool,
}

/// A form that is open below its row.
#[derive(Debug, Clone, PartialEq)]
pub enum Form {
    Profile,
    Token,
    Invite,
    Limit,
    Key(KeyFor),
    /// The address of one more deployment.
    Deployment,
    /// The name of the deployment with this id.
    Rename(Option<String>),
    /// How an outside agent connects.
    ConnectAgent,
    /// The projects of the outside agent with this id.
    AgentProjects(String),
}

#[derive(Debug, Default)]
pub struct Page {
    pub form: Option<Form>,
    /// Why the last change failed.
    pub notice: Option<String>,
    /// A change runs now.
    pub busy: bool,
    /// The row that is open: an account of a model provider, or a member.
    pub open: Option<String>,
    /// What Remove was pressed once for.
    pub confirm: Option<String>,
    /// Connection details show.
    pub details: bool,
    pub name: TextEdit,
    pub email: TextEdit,
    pub admin: bool,
    /// A key, a token's name or a limit.
    pub text: TextEdit,
    /// A device token just made, shown once.
    pub token: Option<String>,
    /// The projects picked for the outside agent that is open.
    pub picked: Vec<String>,
    /// An invite just made: for whom, and its link or code.
    pub invite: Option<Invite>,
}

/// What a change brought back.
pub enum Done {
    Saved,
    Token(String),
    Invite(Box<Invite>),
}

/// Opens a form with empty fields, or closes it.
pub fn toggle(s: &mut State, form: Form) {
    let page = &mut s.account;
    let same = page.form.as_ref() == Some(&form);
    page.notice = None;
    page.token = None;
    page.invite = None;
    page.name = TextEdit::default();
    page.email = TextEdit::default();
    page.text = TextEdit::default();
    page.admin = false;
    if form == Form::Profile
        && let Some(me) = &s.data.me
    {
        page.name = TextEdit::new(me.name.clone());
        page.email = TextEdit::new(if no_email(&me.email) { String::new() } else { me.email.clone() });
    }
    if form == Form::Limit
        && let Some(limit) = s.data.team_spend.as_ref().and_then(|spend| spend.limit_usd)
    {
        page.text = TextEdit::new(limit.0.to_string());
    }
    page.form = (!same).then_some(form);
}

/// The address of a person who gave none.
pub fn no_email(email: &str) -> bool {
    email.ends_with("@users.farstep.invalid")
}

/// Runs one change; the page reads its lists again after it.
fn change(s: &mut State, failed: &'static str, job: impl FnOnce(&Client) -> Result<Done, RpcError> + Send + 'static) {
    if s.account.busy {
        return;
    }
    s.account.busy = true;
    s.account.notice = None;
    s.account.confirm = None;
    run_job(s, move |client| Update::Account(job(client).map_err(|error| error_text(error, failed))));
}

pub fn settled(s: &mut State, result: Result<Done, String>) {
    let page = &mut s.account;
    page.busy = false;
    match result {
        Err(reason) => {
            page.notice = Some(reason);
            return;
        }
        Ok(done) => {
            page.form = None;
            match done {
                Done::Saved => {}
                Done::Token(token) => page.token = Some(token),
                Done::Invite(invite) => page.invite = Some(*invite),
            }
        }
    }
    navigate(s, s.route.clone());
}

pub fn load(client: &Client, data: &mut Data) {
    data.devices = client.call::<ListDevices>(&()).unwrap_or_default();
    // This device first, then the last used.
    data.devices.sort_by(|a, b| b.current.cmp(&a.current).then(b.last_used_at.0.total_cmp(&a.last_used_at.0)));
    data.agent_address = client.call::<GetMe>(&()).ok().and_then(|me| me.agent_address);
    data.passkeys = client.call::<ListPasskeys>(&()).unwrap_or_default();
    data.access_login = client.access_login("GET").ok();
}

pub fn load_team(client: &Client, data: &mut Data) {
    data.members = client.call::<ListMembers>(&()).ok();
    data.team_credentials = client.call::<ListTeamCredentials>(&()).unwrap_or_default();
    data.team_spend = client.call::<GetTeamSpend>(&()).ok();
}

/* ---------- Model accounts ---------- */

/// Saves the pasted key or token.
pub fn save_key(s: &mut State) {
    let Some(Form::Key(KeyFor { provider, renew, team })) = s.account.form.clone() else { return };
    let text = s.account.text.text.trim().to_owned();
    if text.is_empty() || s.account.busy {
        return;
    }
    s.account.busy = true;
    s.account.notice = None;
    run_job(s, move |client| {
        Update::Account(crate::connect::store(client, provider, &text, renew, team).map(|()| Done::Saved))
    });
}

pub fn remove_credential(s: &mut State, credential_id: String, team: bool) {
    let payload = DeleteCredentialPayload { credential_id, team: team.then_some(Some(true)) };
    change(s, "Could not disconnect.", move |client| client.call::<DeleteCredential>(&payload).map(|_| Done::Saved));
}

/* ---------- Account ---------- */

pub fn save_profile(s: &mut State) {
    let payload = UpdateMePayload {
        name: s.account.name.text.trim().to_owned(),
        email: match s.account.email.text.trim() {
            "" => s.data.me.as_ref().map(|me| me.email.clone()).unwrap_or_default(),
            email => email.to_owned(),
        },
    };
    change(s, "Could not save.", move |client| client.call::<UpdateMe>(&payload).map(|_| Done::Saved));
}

pub fn make_token(s: &mut State) {
    let name = match s.account.text.text.trim() {
        "" => "App or CLI".to_owned(),
        name => name.to_owned(),
    };
    change(s, "Could not make a token.", move |client| {
        client.call::<NewDeviceToken>(&NewDeviceTokenPayload { name }).map(Done::Token)
    });
}

pub fn revoke_device(s: &mut State, device_id: String) {
    change(s, "Could not sign it out.", move |client| {
        client.call::<RevokeDevice>(&RevokeDevicePayload { device_id }).map(|_| Done::Saved)
    });
}

/// Saves the projects that are picked for the open outside agent.
pub fn save_agent_projects(s: &mut State) {
    let Some(Form::AgentProjects(device_id)) = s.account.form.clone() else { return };
    let payload = SetAgentProjectsPayload { device_id, project_ids: s.account.picked.clone() };
    change(s, "Could not save.", move |client| client.call::<SetAgentProjects>(&payload).map(|_| Done::Saved));
}

pub fn disconnect_agent(s: &mut State, device_id: String) {
    change(s, "Could not disconnect it.", move |client| {
        client.call::<RevokeDevice>(&RevokeDevicePayload { device_id }).map(|_| Done::Saved)
    });
}

pub fn remove_passkey(s: &mut State, passkey_id: String) {
    change(s, "Could not remove the passkey.", move |client| {
        client.call::<DeletePasskey>(&DeletePasskeyPayload { passkey_id }).map(|_| Done::Saved)
    });
}

/// Turns the sign-in with the Cloudflare Access login on or off.
pub fn set_access_login(s: &mut State, on: bool) {
    change(s, "Could not save. Try again.", move |client| {
        client.access_login(if on { "POST" } else { "DELETE" }).map(|_| Done::Saved)
    });
}

/* ---------- Team ---------- */

/// The link that an invite's code opens (`linkOf`), or the code when the web address is not known.
pub fn invite_link(code: &str) -> String {
    match crate::config::web_url() {
        Some(web) => format!("{}/#invite={code}", web.trim_end_matches('/')),
        None => code.to_owned(),
    }
}

pub fn invite(s: &mut State) {
    let email = s.account.email.text.trim().to_owned();
    if email.is_empty() {
        return;
    }
    let role = if s.account.admin { Role::Admin } else { Role::Member };
    let payload = InviteMemberPayload { email, name: s.account.name.text.trim().to_owned(), role };
    change(s, "Could not make the invite.", move |client| {
        client.call::<InviteMember>(&payload).map(|invite| Done::Invite(Box::new(invite)))
    });
}

pub fn new_link(s: &mut State, member_id: String) {
    change(s, "Could not make a link.", move |client| {
        client.call::<NewInviteLink>(&NewInviteLinkPayload { member_id }).map(|invite| Done::Invite(Box::new(invite)))
    });
}

pub fn set_role(s: &mut State, member_id: String, role: Role) {
    change(s, "Could not change the role.", move |client| {
        client.call::<SetMemberRole>(&SetMemberRolePayload { member_id, role }).map(|_| Done::Saved)
    });
}

pub fn remove_member(s: &mut State, member_id: String) {
    change(s, "Could not remove them.", move |client| {
        client.call::<RemoveMember>(&NewInviteLinkPayload { member_id }).map(|_| Done::Saved)
    });
}

/// The typed limit in dollars: `None` when it is not an amount above zero.
pub fn limit_of(text: &str) -> Option<f64> {
    let amount = text.trim().trim_start_matches('$').replace(',', "").parse::<f64>().ok()?;
    (amount.is_finite() && amount > 0.0).then_some(amount)
}

/// Saves the limit of all shared projects; `None` takes it away.
pub fn save_limit(s: &mut State, limit: Option<f64>) {
    let payload = SetTeamLimitPayload { limit_usd: limit.map(Num) };
    change(s, "The limit was not saved.", move |client| client.call::<SetTeamLimit>(&payload).map(|_| Done::Saved));
}

#[cfg(test)]
mod tests {
    use super::limit_of;

    #[test]
    fn a_limit_is_an_amount_above_zero() {
        assert_eq!(limit_of(" $1,200.50 "), Some(1200.5));
        assert_eq!([limit_of(""), limit_of("0"), limit_of("-5"), limit_of("inf"), limit_of("ten")], [None; 5]);
    }
}
