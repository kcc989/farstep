//! Settings > Tools: the GitHub App and the Linear app agents act as, and the Cloudflare account
//! that projects deploy to (`Integrations.ts`, `Linear.ts`, `Cloudflare.ts`). The forms, their checks (`contract/GitHub.ts`,
//! `contract/Linear.ts`) and the calls; the view is `ui/integrations.rs`.

use rune::TextEdit;

use crate::app::{State, Update, now_ms, run_job};
use crate::generated::contract::{
    ApiFailure, CloudflareAccount, CloudflareConnected, ConnectCloudflare, ConnectCloudflarePayload,
    DisconnectCloudflare, EmptyPayload, ForgetGitHubApp, ForgetLinear, GetCloudflare, GetGitHub, GetLinear,
    ListMemoryPayload, MovedLinearApp, RefreshGitHub, SaveLinearApp, SaveLinearAppPayload, SetLinearProject,
    StartGitHubApp, StartGitHubAppPayload, StartLinearSignIn,
};
use crate::rpc::RpcError;

/// A service with a dialog of its own.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Service {
    GitHub,
    Linear,
    Cloudflare,
}

/// What the page holds besides the two statuses in `Data`.
pub struct Forms {
    /// The service whose dialog is open.
    pub open: Option<Service>,
    /// The person made the app in Linear, and pastes its keys now.
    pub linear_made: bool,
    pub cloudflare_token: TextEdit,
    /// The accounts a token reaches, when there are several to pick from.
    pub cloudflare_accounts: Vec<CloudflareAccount>,
    pub cloudflare_editing: bool,
    pub cloudflare_confirm_remove: bool,
    pub cloudflare_notice: Option<String>,
    pub cloudflare_busy: bool,
    /// The GitHub App's name, on an account of the owner's or (`github_org_owner`) an organization's.
    pub github_name: TextEdit,
    pub github_org_owner: bool,
    pub github_org: TextEdit,
    /// The page that posts the manifest, once the owner asked for it.
    pub github_start: Option<String>,
    pub github_confirm_remove: bool,
    pub github_notice: Option<String>,
    /// The GitHub call that runs now: "start", "refresh" or "remove".
    pub github_busy: Option<&'static str>,
    pub linear_client_id: TextEdit,
    pub linear_client_secret: TextEdit,
    pub linear_webhook_secret: TextEdit,
    /// Showing the app form again over a saved app.
    pub linear_editing: bool,
    /// Linear's consent page, once the owner asked for it.
    pub linear_start: Option<String>,
    pub linear_confirm_remove: bool,
    pub linear_notice: Option<String>,
    /// The Linear call that runs now: "save", "connect", "moved", "project" or "remove".
    pub linear_busy: Option<&'static str>,
}

impl Default for Forms {
    fn default() -> Self {
        Self {
            open: None,
            linear_made: false,
            cloudflare_token: TextEdit::default(),
            cloudflare_accounts: Vec::new(),
            cloudflare_editing: false,
            cloudflare_confirm_remove: false,
            cloudflare_notice: None,
            cloudflare_busy: false,
            github_name: TextEdit::new(default_app_name(now_ms())),
            github_org_owner: false,
            github_org: TextEdit::default(),
            github_start: None,
            github_confirm_remove: false,
            github_notice: None,
            github_busy: None,
            linear_client_id: TextEdit::default(),
            linear_client_secret: TextEdit::default(),
            linear_webhook_secret: TextEdit::default(),
            linear_editing: false,
            linear_start: None,
            linear_confirm_remove: false,
            linear_notice: None,
            linear_busy: None,
        }
    }
}

/// A default App name that is free on GitHub: names there are global, so add a short suffix.
pub fn default_app_name(seed: f64) -> String {
    // The clock's low bits, mixed: any four hex digits do.
    let mixed = (seed as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15) >> 48;
    format!("Farstep {mixed:04x}")
}

/// GitHub App names: at most 34 characters, letters, digits, spaces and `-`.
pub fn app_name_problem(name: &str) -> Option<&'static str> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Some("Give the App a name.");
    }
    if trimmed.chars().count() > 34 {
        return Some("GitHub allows at most 34 characters.");
    }
    let plain = |c: char| c.is_ascii_alphanumeric() || c == ' ' || c == '-';
    if !trimmed.starts_with(|c: char| c.is_ascii_alphanumeric()) || !trimmed.chars().all(plain) {
        return Some("Use letters, digits, spaces and dashes only.");
    }
    None
}

/// GitHub logins: letters, digits and single dashes, at most 39 characters.
pub fn login_problem(login: &str) -> Option<&'static str> {
    let trimmed = login.trim();
    let shape = !trimmed.is_empty()
        && trimmed.len() <= 39
        && trimmed.chars().all(|c| c.is_ascii_alphanumeric() || c == '-')
        && !trimmed.starts_with('-')
        && !trimmed.ends_with('-')
        && !trimmed.contains("--");
    (!shape).then_some("That is not a GitHub account name.")
}

/// A Linear client ID or secret: 8 to 200 letters, digits, `_` and `-`.
pub fn credential_problem(label: &str, value: &str) -> Option<String> {
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Some(format!("Paste the {label}."));
    }
    let plain = trimmed.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-');
    if !plain || !(8..=200).contains(&trimmed.len()) {
        return Some(format!("That does not look like a Linear {label}."));
    }
    None
}

/// The Api's own words when it refused the input, else `fallback`.
pub fn error_text(error: RpcError, fallback: &str) -> String {
    match error {
        RpcError::Api(ApiFailure::Invalid { message }) => message,
        // To try again can't help: only a sign-in can.
        RpcError::Denied(_) => crate::deployments::NOT_SIGNED_IN.to_owned(),
        _ => fallback.to_owned(),
    }
}

/// Closes the dialog and drops what was typed in it.
pub fn close_service(s: &mut State) {
    s.integrations = Forms::default();
}

/// Checks the pasted token and keeps it. `account` is the one picked, when it reaches several.
pub fn connect_cloudflare(s: &mut State, account_id: Option<String>) {
    let forms = &mut s.integrations;
    if forms.cloudflare_busy {
        return;
    }
    let token = forms.cloudflare_token.text.trim().to_owned();
    if token.is_empty() {
        forms.cloudflare_notice = Some("Paste the token first.".into());
        return;
    }
    forms.cloudflare_notice = None;
    forms.cloudflare_busy = true;
    run_job(s, move |client| {
        let answer = client.call::<ConnectCloudflare>(&ConnectCloudflarePayload { token, account_id });
        Update::Cloudflare(answer.map_err(|e| error_text(e, "Could not check the token. Try again.")))
    });
}

/// Disconnect, confirmed: no project deploys from this Farstep any more.
pub fn disconnect_cloudflare(s: &mut State) {
    s.integrations.cloudflare_confirm_remove = false;
    s.integrations.cloudflare_busy = true;
    run_job(s, |client| {
        // The answer can still have an account: the one the installer set up.
        let gone = client.call::<DisconnectCloudflare>(&EmptyPayload {});
        Update::Cloudflare(
            gone.map(|status| CloudflareConnected::Connected { status })
                .map_err(|_| "Could not disconnect the account.".to_owned()),
        )
    });
}

pub fn cloudflare_answered(s: &mut State, answer: Result<CloudflareConnected, String>) {
    let forms = &mut s.integrations;
    forms.cloudflare_busy = false;
    match answer {
        Ok(CloudflareConnected::Connected { status }) => {
            forms.cloudflare_token = TextEdit::default();
            forms.cloudflare_accounts = Vec::new();
            forms.cloudflare_editing = false;
            // The setup of a project's deploys goes on with its next step.
            if matches!(s.route, crate::app::Route::Deploys(_)) {
                forms.open = None;
            }
            s.data.cloudflare = Some(Ok(status));
        }
        Ok(CloudflareConnected::PickAccount { accounts }) => forms.cloudflare_accounts = accounts,
        Err(reason) => forms.cloudflare_notice = Some(reason),
    }
}

/// Reads the three statuses for the page.
pub fn load(client: &crate::rpc::Client, data: &mut crate::app::Data) {
    data.github = Some(client.call::<GetGitHub>(&EmptyPayload {}).map_err(drop));
    data.linear = Some(client.call::<GetLinear>(&EmptyPayload {}).map_err(drop));
    data.cloudflare = Some(client.call::<GetCloudflare>(&EmptyPayload {}).map_err(drop));
}

/// Create on GitHub: checks the form, then asks the Api for the page that posts the manifest.
pub fn start_github(s: &mut State) {
    let forms = &mut s.integrations;
    if forms.github_busy.is_some() {
        return;
    }
    let name = forms.github_name.text.trim().to_owned();
    let organization = forms.github_org_owner.then(|| forms.github_org.text.trim().to_owned());
    let problem = app_name_problem(&name).or_else(|| organization.as_deref().and_then(login_problem));
    if let Some(problem) = problem {
        forms.github_notice = Some(problem.to_owned());
        return;
    }
    forms.github_notice = None;
    forms.github_busy = Some("start");
    run_job(s, move |client| {
        let started = client.call::<StartGitHubApp>(&StartGitHubAppPayload { name, organization });
        Update::GitHubStarted(started.map(|page| page.url).map_err(|e| error_text(e, "Could not start. Try again.")))
    });
}

/// Refresh: reads the App and its installations from GitHub again.
pub fn refresh_github(s: &mut State) {
    if s.integrations.github_busy.is_some() {
        return;
    }
    s.integrations.github_notice = None;
    s.integrations.github_busy = Some("refresh");
    run_job(s, |client| {
        let status = client.call::<RefreshGitHub>(&EmptyPayload {});
        Update::GitHub(status.map_err(|e| error_text(e, "Could not read GitHub.")))
    });
}

/// Remove App, confirmed: Farstep forgets the App. It stays on GitHub until deleted there.
pub fn forget_github(s: &mut State) {
    let forms = &mut s.integrations;
    forms.github_confirm_remove = false;
    forms.github_start = None;
    forms.github_notice = None;
    forms.github_busy = Some("remove");
    run_job(s, |client| {
        let status =
            client.call::<ForgetGitHubApp>(&EmptyPayload {}).and_then(|_| client.call::<GetGitHub>(&EmptyPayload {}));
        Update::GitHub(status.map_err(|_| "Could not remove the App.".to_owned()))
    });
}

/// Save app: checks the three fields, then stores the OAuth app.
pub fn save_linear(s: &mut State) {
    let forms = &mut s.integrations;
    if forms.linear_busy.is_some() {
        return;
    }
    let payload = SaveLinearAppPayload {
        client_id: forms.linear_client_id.text.clone(),
        client_secret: forms.linear_client_secret.text.clone(),
        webhook_secret: forms.linear_webhook_secret.text.clone(),
    };
    let problem = credential_problem("client ID", &payload.client_id)
        .or_else(|| credential_problem("client secret", &payload.client_secret))
        .or_else(|| {
            (!payload.webhook_secret.trim().is_empty())
                .then(|| credential_problem("webhook signing secret", &payload.webhook_secret))
                .flatten()
        });
    if let Some(problem) = problem {
        forms.linear_notice = Some(problem);
        return;
    }
    forms.linear_notice = None;
    forms.linear_busy = Some("save");
    run_job(s, move |client| {
        let status = client.call::<SaveLinearApp>(&payload);
        Update::Linear(status.map_err(|e| error_text(e, "Could not save the app. Try again.")), true)
    });
}

/// Leaves the app form: the secrets typed so far are dropped.
pub fn close_linear_form(s: &mut State) {
    let forms = &mut s.integrations;
    forms.linear_editing = false;
    forms.linear_made = false;
    forms.linear_client_secret = TextEdit::default();
    forms.linear_webhook_secret = TextEdit::default();
    forms.linear_start = None;
}

/// Connect Linear: asks the Api for Linear's consent page.
pub fn connect_linear(s: &mut State) {
    if s.integrations.linear_busy.is_some() {
        return;
    }
    s.integrations.linear_notice = None;
    s.integrations.linear_busy = Some("connect");
    run_job(s, |client| {
        let started = client.call::<StartLinearSignIn>(&EmptyPayload {});
        Update::LinearStarted(started.map(|page| page.url).map_err(|e| error_text(e, "Could not start. Try again.")))
    });
}

/// Which project a mention or a delegation in Linear starts its thread in (`None`: the first).
pub fn set_linear_project(s: &mut State, project_id: Option<String>) {
    s.integrations.linear_busy = Some("project");
    run_job(s, move |client| {
        let status = client.call::<SetLinearProject>(&ListMemoryPayload { project_id });
        Update::Linear(status.map_err(|_| "Could not save the project.".to_owned()), false)
    });
}

/// "I changed them": the owner pasted the new callback and webhook URLs into Linear.
pub fn moved_linear(s: &mut State) {
    s.integrations.linear_notice = None;
    s.integrations.linear_busy = Some("moved");
    run_job(s, |client| {
        let status = client.call::<MovedLinearApp>(&EmptyPayload {});
        Update::Linear(status.map_err(|_| "Could not save that.".to_owned()), false)
    });
}

/// Disconnect, confirmed: Farstep forgets the app and its workspace.
pub fn forget_linear(s: &mut State) {
    let forms = &mut s.integrations;
    forms.linear_confirm_remove = false;
    forms.linear_start = None;
    forms.linear_editing = false;
    forms.linear_notice = None;
    forms.linear_busy = Some("remove");
    run_job(s, |client| {
        let status =
            client.call::<ForgetLinear>(&EmptyPayload {}).and_then(|_| client.call::<GetLinear>(&EmptyPayload {}));
        Update::Linear(status.map_err(|_| "Could not remove Linear.".to_owned()), false)
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn checks_names_as_the_contract_does() {
        assert_eq!(app_name_problem("Farstep 32f0"), None);
        assert_eq!(app_name_problem("  "), Some("Give the App a name."));
        assert_eq!(app_name_problem(&"a".repeat(35)), Some("GitHub allows at most 34 characters."));
        assert_eq!(app_name_problem("-farstep"), Some("Use letters, digits, spaces and dashes only."));
        assert_eq!(app_name_problem("far_step"), Some("Use letters, digits, spaces and dashes only."));
        assert_eq!(login_problem("acme-inc"), None);
        assert!(login_problem("acme--inc").is_some());
        assert!(login_problem("acme-").is_some());
        assert!(login_problem("").is_some());
        assert_eq!(credential_problem("client ID", "abcdef0123456789"), None);
        assert_eq!(credential_problem("client ID", " "), Some("Paste the client ID.".into()));
        assert_eq!(
            credential_problem("client secret", "short"),
            Some("That does not look like a Linear client secret.".into())
        );
        let name = default_app_name(1_797_615_797_161.0);
        assert!(name.starts_with("Farstep ") && name.len() == 12 && app_name_problem(&name).is_none());
    }
}
