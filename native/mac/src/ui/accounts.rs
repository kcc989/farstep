//! Settings > Models, Accounts (`Credentials.ts`): one row for each company, with its sign-ins
//! under it.

use rune::{El, Icon, col, row};

use super::flat::{bad, danger, input, item, line, note, primary, rows, section, share, soft_button, text_link, tile};
use super::parts::{label, quiet_button, spinner};
use crate::account::{Form, KeyFor, remove_credential, save_key, toggle};
use crate::app::{Connect, Route, State, cancel_connect, connect_card, connect_local, provider_name};
use crate::beside::{go, on_side};
use crate::generated::contract::{Credential, CredentialStatus, Provider};
use crate::generated::tokens::Palette;
use crate::theme::sans;

/// The provider logos the web app serves from packages/web/public/logos (MIT, lobehub icons).
const CLAUDE: Icon = Icon::svg("logo-claude", include_str!("../../../../packages/web/public/logos/claude.svg"));
const CHATGPT: Icon = Icon::svg("logo-chatgpt", include_str!("../../../../packages/web/public/logos/chatgpt.svg"));
const ANTIGRAVITY: Icon =
    Icon::svg("logo-antigravity", include_str!("../../../../packages/web/public/logos/antigravity.svg"));
const OPENROUTER: Icon =
    Icon::svg("logo-openrouter", include_str!("../../../../packages/web/public/logos/openrouter.svg"));

const DAY: f64 = 86_400_000.0;

/// A company, what its account is, and the sign-ins it has.
struct Account {
    name: &'static str,
    about: &'static str,
    providers: &'static [Provider],
}

const ACCOUNTS: [Account; 4] = [
    Account {
        name: "Claude",
        about: "Your Pro or Max plan, or an API key",
        providers: &[Provider::ClaudeSubscription, Provider::AnthropicKey],
    },
    Account { name: "ChatGPT", about: "Your Plus or Pro plan", providers: &[Provider::CodexSubscription] },
    Account {
        name: "Google Antigravity",
        about: "Your Google account",
        providers: &[Provider::AntigravitySubscription],
    },
    Account { name: "OpenRouter", about: "Any model, with one key", providers: &[Provider::OpenrouterKey] },
];

fn about(provider: Provider) -> &'static str {
    match provider {
        Provider::ClaudeSubscription => "Pro, Max or Ultra plan. Runs Claude Code.",
        Provider::CodexSubscription => "Plus or Pro plan. Runs Codex.",
        Provider::AntigravitySubscription => "Your Google account. Runs the agy CLI.",
        Provider::OpenrouterKey => "Any model, billed to your OpenRouter account.",
        Provider::AnthropicKey => "Claude models, billed to your API credits. No workspace needed for chat.",
    }
}

pub fn logo(provider: Provider) -> &'static Icon {
    match provider {
        Provider::ClaudeSubscription | Provider::AnthropicKey => &CLAUDE,
        Provider::CodexSubscription => &CHATGPT,
        Provider::AntigravitySubscription => &ANTIGRAVITY,
        Provider::OpenrouterKey => &OPENROUTER,
    }
}

fn is_key(provider: Provider) -> bool {
    matches!(provider, Provider::OpenrouterKey | Provider::AnthropicKey)
}

/// What a sign-in needs, or `None` while it works.
pub fn trouble(credential: &Credential, now: f64) -> Option<String> {
    match (credential.status, credential.expires_at) {
        (CredentialStatus::Failed, _) if is_key(credential.provider) => Some("Key stopped working".into()),
        (CredentialStatus::Failed, _) => Some("Not signed in".into()),
        (CredentialStatus::Expiring, Some(at)) => {
            Some(format!("Ends in {} days", ((at.0 - now) / DAY).round().max(0.0)))
        }
        _ => None,
    }
}

fn renew_text(credential: &Credential) -> &'static str {
    match credential.status {
        CredentialStatus::Failed if is_key(credential.provider) => "Reconnect",
        CredentialStatus::Failed => "Sign in again",
        _ => "Renew",
    }
}

/// Starts a sign-in: the provider's own on this Mac, or the place to paste a key.
fn start(s: &mut State, account: &str, provider: Provider, renew: Option<String>) {
    s.account.open = Some(account.to_owned());
    if is_key(provider) {
        toggle(s, Form::Key(KeyFor { provider, renew, team: false }));
    } else {
        connect_local(s, provider, renew);
    }
}

/// Starts the sign-in that a thread waits for, in Settings. `url` is the thread's `reauth_url`, a
/// path of the web app that ends with the credential's id.
pub fn sign_in_again(s: &mut State, url: &str) {
    let id = url.split_once("#credential-").map(|(_, id)| id.to_owned());
    let mine = s.data.credentials.iter().find(|credential| Some(&credential.id) == id.as_ref()).cloned();
    let Some(credential) = mine else {
        // Not one of the person's own: a key of the organization.
        let shared = s.data.project.as_ref().is_some_and(crate::plugins::shared);
        go(s, if shared { Route::Team } else { Route::Models });
        return;
    };
    go(s, Route::Models);
    on_side(s, false, |s| {
        let account = ACCOUNTS.iter().find(|account| account.providers.contains(&credential.provider));
        // It can work again by now, after a sign-in on another device.
        if let (Some(account), Some(_)) = (account, trouble(&credential, s.now)) {
            start(s, account.name, credential.provider, Some(credential.id.clone()));
        }
    });
}

fn start_button(base: El, account: &'static str, provider: Provider, renew: Option<&Credential>) -> El {
    let id = renew.map(|credential| credential.id.clone());
    base.key(format!("connect-{}", connect_card(provider, id.as_deref())))
        .on_press(move |s: &mut State| start(s, account, provider, id.clone()))
}

/// The place to paste a key or a token, while it is open.
pub fn key_form(s: &State, p: &Palette, key: &KeyFor) -> Option<El> {
    (s.account.form.as_ref() == Some(&Form::Key(key.clone()))).then(|| {
        let what = if is_key(key.provider) { "API key" } else { "Token" };
        let hint = if is_key(key.provider) { "Paste the API key" } else { "Paste the token" };
        let field = input(p, "account-key", what, &s.account.text, true, hint)
            .secure()
            .on_edit(|s: &mut State| &mut s.account.text)
            .on_submit(|s: &mut State, _| save_key(s));
        let save = primary(p, if s.account.busy { "Checking" } else { "Save" }).key("account-key-save");
        let again = key.clone();
        col()
            .w_full()
            .pt(8.0)
            .gap(8.0)
            .child(
                row()
                    .w_full()
                    .gap(8.0)
                    .items_center()
                    .child(share(field))
                    .child(super::flat::press_if(!s.account.busy, save, save_key))
                    .child(
                        quiet_button(p, "Cancel")
                            .key("account-key-cancel")
                            .on_press(move |s: &mut State| toggle(s, Form::Key(again.clone()))),
                    ),
            )
            .children(s.account.notice.as_ref().map(|notice| bad(p, notice)))
    })
}

/// `.cred-flow` while the browser has the sign-in, or why it failed.
fn connect_flow(p: &Palette, connect: &Connect, card: String) -> El {
    match &connect.error {
        None => row()
            .w_full()
            .pt(8.0)
            .gap(8.0)
            .items_center()
            .child(spinner(14.0, p, p.ink3.c()))
            .child(
                note(p, "Approve in your browser. This page updates when the sign-in is done.")
                    .grow(1.0)
                    .flex_basis(0.0)
                    .min_w(0.0),
            )
            .child(
                quiet_button(p, "Cancel")
                    .key(format!("connect-cancel-{card}"))
                    .on_press(move |s: &mut State| cancel_connect(s, &card)),
            ),
        Some(reason) => bad(p, reason).pt(8.0),
    }
}

/// One sign-in of an open account: what it is, its state and what to do with it.
fn sign_in(s: &State, p: &Palette, account: &'static str, provider: Provider, saved: Option<&Credential>) -> El {
    let id = saved.map(|credential| credential.id.as_str());
    let card = connect_card(provider, id);
    let connect = s.connect.get(&card);
    let running = connect.is_some_and(|connect| connect.error.is_none());
    let key = KeyFor { provider, renew: id.map(str::to_owned), team: false };
    let typing = s.account.form.as_ref() == Some(&Form::Key(key.clone()));
    let mut fallback = None;
    let side: Vec<El> = match saved {
        _ if running => vec![label("Waiting for you", sans(13.0, 19.5, 500.0), p.signal.c())],
        _ if typing => Vec::new(),
        Some(credential) if s.account.confirm.as_ref() == Some(&credential.id) => {
            let id = credential.id.clone();
            vec![
                danger(p, "Disconnect")
                    .key("disconnect-yes")
                    .on_press(move |s: &mut State| remove_credential(s, id.clone(), false)),
                quiet_button(p, "Keep").key("disconnect-no").on_press(|s: &mut State| s.account.confirm = None),
            ]
        }
        Some(credential) => {
            let id = credential.id.clone();
            let remove = quiet_button(p, "Disconnect")
                .key(format!("disconnect-{id}"))
                .on_press(move |s: &mut State| s.account.confirm = Some(id.clone()));
            let renew = trouble(credential, s.now)
                .map(|_| start_button(primary(p, renew_text(credential)), account, provider, Some(credential)));
            fallback = renew.is_some().then_some(());
            renew.into_iter().chain([remove]).collect()
        }
        None => {
            fallback = Some(());
            vec![start_button(soft_button(p, "Connect"), account, provider, None)]
        }
    };
    // Claude's own command line makes a token too, for a Mac whose browser cannot sign in.
    let fallback = (fallback.is_some() && provider == Provider::ClaudeSubscription).then(|| {
        let key = key.clone();
        row().w_full().child(
            text_link(p, "Paste a token from claude setup-token")
                .key("claude-token")
                .on_press(move |s: &mut State| toggle(s, Form::Key(key.clone()))),
        )
    });
    let sub = match saved {
        Some(credential) => match trouble(credential, s.now) {
            Some(text) => text,
            None if !credential.label.is_empty() && credential.label != provider_name(provider) => {
                format!("Connected · {}", credential.label)
            }
            None => "Connected".into(),
        },
        None => about(provider).into(),
    };
    col()
        .key(format!("sign-in-{card}"))
        .w_full()
        .child(line(p, Some(tile(logo(provider), 30.0)), provider_name(provider), &sub, side))
        .children(connect.map(|connect| connect_flow(p, connect, card)))
        .children(key_form(s, p, &key))
        .children(fallback)
}

/// What a connected account runs on, in a few words (`connectedAs`).
fn connected_as(provider: Provider) -> &'static str {
    match provider {
        Provider::ClaudeSubscription | Provider::CodexSubscription => "Subscription",
        Provider::AntigravitySubscription => "Your Google account",
        Provider::AnthropicKey | Provider::OpenrouterKey => "API key",
    }
}

fn account_row(s: &State, p: &Palette, account: &'static Account) -> El {
    let mine: Vec<&Credential> =
        s.data.credentials.iter().filter(|credential| account.providers.contains(&credential.provider)).collect();
    let broken = mine.iter().find_map(|credential| Some((*credential, trouble(credential, s.now)?)));
    let several = account.providers.len() > 1;
    let sub = match &broken {
        _ if mine.is_empty() => account.about.to_owned(),
        Some((credential, text)) if several => format!("{}: {text}", connected_as(credential.provider)),
        Some((_, text)) => text.clone(),
        None => {
            let mut names: Vec<&str> = mine.iter().map(|credential| connected_as(credential.provider)).collect();
            names.dedup();
            names.join(" and ")
        }
    };
    let waits = account.providers.iter().any(|provider| {
        let of = |id: Option<&str>| s.connect.contains_key(&connect_card(*provider, id));
        of(None) || mine.iter().any(|credential| of(Some(&credential.id)))
    });
    let open = waits || s.account.open.as_deref() == Some(account.name);
    let flip = move |s: &mut State| {
        s.account.form = None;
        s.account.confirm = None;
        s.account.open = if s.account.open.as_deref() == Some(account.name) { None } else { Some(account.name.into()) };
    };
    let mut side = Vec::new();
    if let (Some((credential, _)), false) = (&broken, open) {
        let renew = primary(p, renew_text(credential));
        side.push(start_button(renew, account.name, credential.provider, Some(credential)));
    }
    let key = format!("account-{}", account.name);
    if !mine.is_empty() || (open && !waits) {
        let text = match (open, mine.is_empty()) {
            (true, true) => "Close",
            (true, false) => "Done",
            _ => "Manage",
        };
        side.push(quiet_button(p, text).key(key).on_press(flip));
    } else if !open && several {
        side.push(soft_button(p, "Connect").key(key).on_press(flip));
    } else if !open {
        side.push(start_button(soft_button(p, "Connect"), account.name, account.providers[0], None));
    }
    let under = open.then(|| {
        col().w_full().children(account.providers.iter().flat_map(|provider| {
            let saved: Vec<_> = mine.iter().filter(|credential| credential.provider == *provider).collect();
            if saved.is_empty() {
                vec![sign_in(s, p, account.name, *provider, None)]
            } else {
                saved.into_iter().map(|one| sign_in(s, p, account.name, *provider, Some(one))).collect()
            }
        }))
    });
    item(line(p, Some(tile(logo(account.providers[0]), 40.0)), account.name, &sub, side), under)
}

pub fn accounts(s: &State, p: &Palette) -> El {
    // A failure that belongs to no open form, such as Disconnect.
    let notice = s.account.notice.as_ref().filter(|_| s.account.form.is_none()).map(|notice| bad(p, notice));
    section(p, "Accounts", None, notice.into_iter().chain([rows(p, ACCOUNTS.iter().map(|one| account_row(s, p, one)))]))
}
