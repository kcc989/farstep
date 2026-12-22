//! Settings > Credentials (`Credentials.ts`): one card per provider, connected or not.

use rune::{El, Icon, col, el, row};

use super::parts::{button, elevate, icon, label, quiet_button, spinner};
use crate::app::{Connect, State, cancel_connect, connect_card, connect_local, provider_name};
use crate::generated::contract::{Credential, CredentialStatus, Provider};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::theme::sans;

/// The provider logos the web app serves from packages/web/public/logos (MIT, lobehub icons).
const CLAUDE: Icon = Icon::svg("logo-claude", include_str!("../../../../packages/web/public/logos/claude.svg"));
const CHATGPT: Icon = Icon::svg("logo-chatgpt", include_str!("../../../../packages/web/public/logos/chatgpt.svg"));
const ANTIGRAVITY: Icon =
    Icon::svg("logo-antigravity", include_str!("../../../../packages/web/public/logos/antigravity.svg"));
const OPENROUTER: Icon =
    Icon::svg("logo-openrouter", include_str!("../../../../packages/web/public/logos/openrouter.svg"));

/// Subscriptions first, then the key.
const ORDER: [Provider; 5] = [
    Provider::ClaudeSubscription,
    Provider::CodexSubscription,
    Provider::AntigravitySubscription,
    Provider::OpenrouterKey,
    Provider::AnthropicKey,
];

const DAY: f64 = 86_400_000.0;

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
        Provider::ClaudeSubscription => &CLAUDE,
        Provider::CodexSubscription => &CHATGPT,
        Provider::AntigravitySubscription => &ANTIGRAVITY,
        Provider::OpenrouterKey => &OPENROUTER,
        Provider::AnthropicKey => &CLAUDE,
    }
}

/// The fallback link under a card that needs a sign-in, where the provider has one.
fn fallback(provider: Provider) -> Option<&'static str> {
    match provider {
        Provider::OpenrouterKey => Some("Paste a key instead"),
        Provider::ClaudeSubscription => Some("Paste a token from claude setup-token"),
        _ => None,
    }
}

pub fn view(s: &State, p: &Palette) -> El {
    let head =
        col().child(label("Credentials", sans(tokens::TYPE_TITLE, 28.6, 600.0).tracking(-0.52), p.ink.c())).child(
            label(
                "Connect each provider once. Every thread and container uses it.",
                sans(13.5, 20.25, 400.0),
                p.ink3.c(),
            )
            .mt(6.0),
        );
    let mut cards = col().w_full().gap(10.0);
    for provider in ORDER {
        let mine: Vec<&Credential> =
            s.data.credentials.iter().filter(|credential| credential.provider == provider).collect();
        if mine.is_empty() {
            cards = cards.child(empty_card(p, provider, s.connect.get(&connect_card(provider, None))));
        }
        for credential in mine {
            let connect = s.connect.get(&connect_card(provider, Some(&credential.id)));
            cards = cards.child(credential_card(p, credential, s.now, connect));
        }
    }
    let page = col().w_full().max_w(824.0).pt(48.0).px(32.0).pb(72.0).gap(28.0).child(head).child(cards);
    col().w_full().h_full().items_center().child(page)
}

/// `.logo-tile`: the provider's own logo on a white tile, the same in light and dark.
pub fn logo_tile(provider: Provider) -> El {
    el().size(40.0, 40.0)
        .center()
        .radius(10.0)
        .fill(rune::Color::srgb(0xffffff))
        .border(1.0, rune::Color::srgb(0x000000).alpha(0.08))
        .child(rune::icon(logo(provider), 22.0))
}

/// `.cred-head`: logo, name and what the plan is, and the card's status and action.
fn head(p: &Palette, provider: Provider, side: El) -> El {
    row()
        .w_full()
        .gap(12.0)
        .items_center()
        .child(logo_tile(provider))
        .child(
            col()
                .grow(1.0)
                .min_w(0.0)
                .child(label(provider_name(provider), sans(15.0, 22.5, 600.0), p.ink.c()))
                .child(label(about(provider), sans(12.5, 18.75, 400.0), p.ink3.c()).mt(1.0)),
        )
        .child(side)
}

fn card(p: &Palette) -> El {
    elevate(col().w_full().py(16.0).px(18.0).radius(tokens::RADIUS_CARD).fill(p.raised.c()), p.card)
}

/// `.cred-alt` and `.cred-label`: quiet lines under the name.
fn under(p: &Palette, text: &str, gap: f32) -> El {
    label(text, sans(12.5, 18.75, 400.0), p.ink3.c()).mt(gap).ml(52.0)
}

/// Connect, wired where the sign-in runs on this Mac (the three subscriptions).
fn connect_button(p: &Palette, provider: Provider, text: &str, renew: Option<String>) -> El {
    let plain = button(p, text, true, 32.0);
    if matches!(provider, Provider::OpenrouterKey | Provider::AnthropicKey) {
        return plain;
    }
    plain.key(format!("connect-{}", connect_card(provider, renew.as_deref()))).on_press(move |s: &mut State| {
        connect_local(s, provider, renew.clone());
    })
}

/// `.cred-flow` while the browser has the sign-in, or why it failed.
fn connect_flow(p: &Palette, connect: &Connect, card: String) -> El {
    match &connect.error {
        None => row()
            .w_full()
            .mt(12.0)
            .gap(8.0)
            .items_center()
            .child(spinner(14.0, p, p.ink3.c()))
            .child(
                label(
                    "Approve in your browser. This page updates when the sign-in is done.",
                    sans(13.0, 19.5, 400.0),
                    p.ink2.c(),
                )
                .grow(1.0),
            )
            .child(
                quiet_button(p, "Cancel")
                    .key(format!("connect-cancel-{card}"))
                    .on_press(move |s: &mut State| cancel_connect(s, &card)),
            ),
        Some(reason) => label(reason.clone(), sans(13.0, 19.5, 400.0), p.signal.c()).mt(12.0),
    }
}

fn waiting(p: &Palette) -> El {
    row().child(label("Waiting for you", sans(13.0, 19.5, 500.0), p.signal.c()))
}

fn credential_card(p: &Palette, credential: &Credential, now: f64, connect: Option<&Connect>) -> El {
    let provider = credential.provider;
    let key = matches!(provider, Provider::OpenrouterKey | Provider::AnthropicKey);
    let (status, ok) = match (credential.status, credential.expires_at) {
        (CredentialStatus::Failed, _) => {
            (if key { "Key stopped working".to_owned() } else { "Not signed in".to_owned() }, false)
        }
        (CredentialStatus::Expiring, Some(at)) => {
            (format!("Ends in {} days", ((at.0 - now) / DAY).round().max(0.0)), false)
        }
        _ => ("Connected".to_owned(), true),
    };
    let status_view = if ok {
        row().gap(5.0).items_center().child(icon(&icons::CHECK_W22, 14.0, p.ink2.c())).child(label(
            status,
            sans(13.0, 19.5, 400.0),
            p.ink2.c(),
        ))
    } else {
        row().child(label(status, sans(13.0, 19.5, 500.0), p.signal.c()))
    };
    let action = if ok {
        row()
            .key(format!("disconnect-{}", credential.id))
            .h(32.0)
            .px(12.0)
            .items_center()
            .radius(tokens::RADIUS_CONTROL)
            .child(label("Disconnect", sans(13.0, 16.0, 500.0), p.ink2.c()))
    } else {
        let text = match credential.status {
            CredentialStatus::Failed if key => "Reconnect",
            CredentialStatus::Failed => "Sign in again",
            _ => "Renew",
        };
        connect_button(p, provider, text, Some(credential.id.clone()))
    };
    let running = connect.is_some_and(|connect| connect.error.is_none());
    let side = if running { waiting(p) } else { row().gap(12.0).items_center().child(status_view).child(action) };
    let mut body = card(p).child(head(p, provider, side));
    let named = !credential.label.is_empty() && credential.label != provider_name(provider);
    if named {
        body = body.child(under(p, &credential.label, 4.0));
    }
    if let Some(connect) = connect {
        body = body.child(connect_flow(p, connect, connect_card(provider, Some(&credential.id))));
    }
    if !ok
        && !running
        && let Some(text) = fallback(provider)
    {
        body = body.child(under(p, text, 8.0));
    }
    body
}

fn empty_card(p: &Palette, provider: Provider, connect: Option<&Connect>) -> El {
    let running = connect.is_some_and(|connect| connect.error.is_none());
    let side = if running { waiting(p) } else { connect_button(p, provider, "Connect", None) };
    let mut body = card(p).child(head(p, provider, side));
    if let Some(connect) = connect {
        body = body.child(connect_flow(p, connect, connect_card(provider, None)));
    }
    if !running && let Some(text) = fallback(provider) {
        body = body.child(under(p, text, 8.0));
    }
    body
}
