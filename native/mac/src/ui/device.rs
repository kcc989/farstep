//! Settings, Account, This device (`Device.ts`): appearance, push, the owner token and
//! the Api this app talks to.

use rune::{El, col, row, text_input};

use super::parts::{button, elevate, label, page_head, segmented, setting_head, settings_page};
use crate::app::{
    Appearance, State, accept_connect, flip_suggests, save_access, save_server, save_token, sign_in_with_browser,
    sign_out,
};
use crate::config;
use crate::generated::tokens::{self, Palette};
use crate::theme::{mono, sans};
use crate::update::Offer;

pub fn view(s: &State, p: &Palette) -> El {
    let head = page_head(
        p,
        "This device",
        "How Farstep looks and reaches you here. Nothing on this page leaves the device.",
        None,
    );

    let choices = [(Appearance::System, "System"), (Appearance::Light, "Light"), (Appearance::Dark, "Dark")];
    let appearance = col()
        .w_full()
        .gap(12.0)
        .child(row().w_full().child(setting_head(p, "Appearance", "System follows the device setting.")))
        .child(row().child(segmented(p, &choices, s.appearance, |s, choice| s.appearance = choice)));

    let suggests = row()
        .w_full()
        .items_center()
        .child(
            setting_head(
                p,
                "Suggest the next message",
                "After an answer, the message box shows what you could say next. Tab uses it.",
            )
            .grow(1.0),
        )
        .child(super::controls::switch(p, s.suggests).key("suggests").on_press(flip_suggests));

    let (status, offer) = crate::update::status(s);
    let updates = row().w_full().gap(12.0).items_center().child(setting_head(p, "Updates", &status)).children(
        offer.map(|offer| match offer {
            Offer::Check => {
                button(p, "Check for updates", false, 36.0).key("update-check").on_press(crate::update::check_now)
            }
            Offer::Install => {
                button(p, "Install", true, 36.0).key("update-install").on_press(crate::update::restart_now)
            }
            Offer::Restart => {
                button(p, "Restart to update", true, 36.0).key("update-install").on_press(crate::update::restart_now)
            }
        }),
    );

    let push = col()
        .w_full()
        .gap(12.0)
        .child(setting_head(p, "Notifications", "You hear about threads that wait on you or are ready for review."))
        .child(
            elevate(
                row()
                    .w_full()
                    .py(12.0)
                    .px(16.0)
                    .gap(12.0)
                    .items_center()
                    .radius(tokens::RADIUS_CARD)
                    .fill(p.raised.c()),
                p.group,
            )
            .child(label("Push to this device", sans(14.0, 21.0, 500.0), p.ink.c()).grow(1.0))
            .child(label("Not in the Mac app yet", sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c())),
        );

    let shown: El = if s.show_token {
        text_input(&s.token_edit, mono(12.5, 16.0, 400.0))
            .key("token")
            .label("Owner token")
            .placeholder("Paste the owner token", p.ink3.c())
            .color(p.ink.c())
            .on_edit(|s: &mut State| &mut s.token_edit)
            .on_submit(|s: &mut State, _| save_token(s))
            .grow(1.0)
    } else {
        let dots = if config::token().is_some() { "•".repeat(20) } else { "Not signed in".into() };
        label(dots, mono(12.5, 16.0, 400.0), p.ink.c()).truncate()
    };
    let token_box = row()
        .grow(1.0)
        .min_w(0.0)
        .py(9.0)
        .px(12.0)
        .radius(10.0)
        .fill(p.sunken.c())
        .border(1.0, p.line.c())
        .child(shown);
    let toggle = button(p, if s.show_token { "Hide" } else { "Show" }, false, 36.0).on_press(|s: &mut State| {
        s.show_token = !s.show_token;
        s.token_edit = rune::TextEdit::new(config::token().unwrap_or_default());
    });
    let owner = col()
        .w_full()
        .gap(12.0)
        .child(setting_head(p, "Owner token", "Paste it on your other devices to sign in. Keep it private."))
        .child(row().w_full().gap(8.0).items_center().child(token_box).child(toggle));

    let input = text_input(&s.server, mono(14.0, 21.0, 400.0))
        .key("server")
        .label("Server")
        .color(p.ink.c())
        .on_edit(|s: &mut State| &mut s.server)
        .on_submit(|s: &mut State, _| save_server(s));
    let field = row()
        .grow(1.0)
        .min_w(0.0)
        .h(38.0)
        .px(12.0)
        .items_center()
        .radius(10.0)
        .fill(p.sunken.c())
        .border(1.0, p.line.c())
        .child(input.grow(1.0));
    let server = col()
        .w_full()
        .gap(12.0)
        .child(setting_head(p, "Server", "Desktop and mobile apps point here. Saving reloads the app."))
        .child(
            row()
                .w_full()
                .gap(8.0)
                .items_center()
                .child(field)
                .child(button(p, "Save", false, 36.0).on_press(save_server)),
        );
    let secret_saved = config::read().access_client_secret.is_some();
    let field_box = || {
        row()
            .grow(1.0)
            .flex_basis(0.0)
            .min_w(0.0)
            .h(38.0)
            .px(12.0)
            .items_center()
            .radius(10.0)
            .fill(p.sunken.c())
            .border(1.0, p.line.c())
    };
    let access_id = text_input(&s.access_id, mono(14.0, 21.0, 400.0))
        .key("access-id")
        .label("Access client ID")
        .placeholder("Client ID", p.ink3.c())
        .color(p.ink.c())
        .on_edit(|s: &mut State| &mut s.access_id)
        .on_submit(|s: &mut State, _| save_access(s));
    let access_secret = text_input(&s.access_secret, mono(14.0, 21.0, 400.0))
        .key("access-secret")
        .label("Access client secret")
        .secure()
        .placeholder(if secret_saved { "Secret saved" } else { "Client secret" }, p.ink3.c())
        .color(p.ink.c())
        .on_edit(|s: &mut State| &mut s.access_secret)
        .on_submit(|s: &mut State, _| save_access(s));
    let web_address = text_input(&s.web_address, mono(14.0, 21.0, 400.0))
        .key("web-address")
        .label("Web app address")
        .placeholder("https://", p.ink3.c())
        .color(p.ink.c())
        .on_edit(|s: &mut State| &mut s.web_address)
        .on_submit(|s: &mut State, _| sign_in_with_browser(s));
    let waiting = s.browser_sign_in.is_some();
    let status = match config::access_signed_in() {
        Some((true, exp)) => format!("Signed in with Access until {}.", day_of(exp)),
        Some((false, _)) => "Your Access sign-in ran out. Sign in with browser again.".into(),
        None => "Opens the web app in your browser. One step sets the server, your owner token and the Cloudflare Access sign-in.".into(),
    };
    let access = col()
        .w_full()
        .gap(12.0)
        .child(setting_head(p, "Sign in with browser", &status))
        .child(
            row().w_full().gap(8.0).items_center().child(field_box().child(web_address.grow(1.0))).child(
                button(p, if waiting { "Cancel" } else { "Sign in with browser" }, false, 36.0)
                    .key("browser-sign-in")
                    .on_press(sign_in_with_browser),
            ),
        )
        .child(label(
            "Or a Cloudflare Access service token, for when a browser can't sign in. Leave the ID empty to clear it.",
            sans(tokens::TYPE_META, 18.75, 400.0),
            p.ink3.c(),
        ))
        .child(
            row()
                .w_full()
                .gap(8.0)
                .items_center()
                .child(field_box().child(access_id.grow(1.0)))
                .child(field_box().child(access_secret.grow(1.0)))
                .child(button(p, "Save", false, 36.0).key("access-save").on_press(save_access)),
        );
    let mut items = vec![head];
    if let Some(link) = &s.connect_link {
        let host = link.api.split("://").nth(1).unwrap_or(&link.api).to_owned();
        let what = if link.token.is_some() { "its owner token" } else { "no owner token" };
        items.push(
            elevate(
                row()
                    .key("connect-card")
                    .w_full()
                    .py(14.0)
                    .px(16.0)
                    .gap(12.0)
                    .items_center()
                    .radius(tokens::RADIUS_CARD)
                    .fill(p.raised.c()),
                p.group,
            )
            .child(
                col()
                    .grow(1.0)
                    .min_w(0.0)
                    .child(label(format!("Connect to {host}?"), sans(14.0, 21.0, 600.0), p.ink.c()))
                    .child(
                        label(
                            format!(
                                "A link asks this app to use {} with {what}. Connect only if you opened it.",
                                link.api
                            ),
                            sans(tokens::TYPE_META, 18.75, 400.0),
                            p.ink3.c(),
                        )
                        .wrap()
                        .mt(3.0),
                    ),
            )
            .child(
                button(p, "Cancel", false, 36.0).key("connect-cancel").on_press(|s: &mut State| s.connect_link = None),
            )
            .child(button(p, "Connect", true, 36.0).key("connect-accept").on_press(accept_connect)),
        );
    }
    items.extend([appearance, suggests, updates, push, owner, server, access]);
    if let Some(notice) = &s.device_notice {
        items.push(label(notice, sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()));
    }
    items.push(row().pt(4.0).child(button(p, "Sign out on this device", false, 36.0).on_press(sign_out)));
    col()
        .key("device-page")
        .w_full()
        .h_full()
        .scroll(rune::ScrollSpec { stick_bottom: false })
        .child(settings_page(items))
}

/// A Unix time in seconds as a day, like "Jan 19".
fn day_of(secs: i64) -> String {
    jiff::Timestamp::from_second(secs)
        .map(|t| t.to_zoned_datetime(jiff::tz::TimeZone::system()).strftime("%b %-d").to_string())
        .unwrap_or_default()
}
