//! Settings > Team, for admins (`People.ts`, `Organization.ts`): who can sign in, and the keys and
//! the limit of shared projects.

use rune::{El, col, row};

use super::accounts::{key_form, logo, trouble};
use super::flat::{
    avatar, bad, buttons, copy_row, danger, input, item, line, note, page, press_if, primary, rows, section, segments,
    share, soft_button, tile,
};
use super::parts::quiet_button;
use crate::account::{
    Form, KeyFor, invite, invite_link, limit_of, new_link, no_email, remove_credential, remove_member, save_limit,
    set_role, toggle,
};
use crate::app::{State, ago, provider_name};
use crate::generated::contract::{Credential, Member, Provider, Role};
use crate::generated::tokens::Palette;

/// `TEAM_PROVIDERS`: a plan is for one person, so shared projects take keys only.
const KEYS: [(Provider, &str); 2] = [
    (Provider::AnthropicKey, "Claude models, billed to your organization's API credits."),
    (Provider::OpenrouterKey, "Any model, billed to your organization's OpenRouter account."),
];

/// How a member signs in: "1 passkey, GitHub".
fn ways(member: &Member, now: f64) -> String {
    if !member.joined {
        return "Invited, not joined yet".into();
    }
    let passkeys = member.passkeys.0 as usize;
    let count = (passkeys > 0).then(|| format!("{passkeys} passkey{}", if passkeys == 1 { "" } else { "s" }));
    let providers = member.providers.iter().map(|id| match id.as_str() {
        "github" => "GitHub".to_owned(),
        "google" => "Google".to_owned(),
        id => id.to_owned(),
    });
    let all: Vec<String> = count.into_iter().chain(providers).collect();
    if all.is_empty() {
        match ago(member.created_at.0, now).as_str() {
            "now" => "Joined just now".into(),
            text => format!("Joined {text} ago"),
        }
    } else {
        all.join(", ")
    }
}

fn member_row(s: &State, p: &Palette, member: &Member) -> El {
    let me = s.data.me.as_ref().is_some_and(|me| me.id == member.id);
    let open = !me && s.account.open.as_ref() == Some(&member.id);
    let role = if member.role == Role::Admin { "Admin" } else { "Member" };
    let email = if no_email(&member.email) { "" } else { member.email.as_str() };
    let ways = ways(member, s.now);
    let sub = [role, email, &ways].into_iter().filter(|part| !part.is_empty()).collect::<Vec<_>>().join(" · ");
    let id = member.id.clone();
    let side = if me {
        note(p, "You")
    } else {
        quiet_button(p, if open { "Done" } else { "Manage" }).key(format!("member-{id}")).on_press(
            move |s: &mut State| {
                s.account.confirm = None;
                s.account.open = if s.account.open.as_ref() == Some(&id) { None } else { Some(id.clone()) };
            },
        )
    };
    let under = open.then(|| {
        let (link, change, ask, yes) = (member.id.clone(), member.id.clone(), member.id.clone(), member.id.clone());
        if s.account.confirm.as_ref() == Some(&member.id) {
            return buttons([
                note(p, "This signs them out everywhere. Their data stays."),
                danger(p, "Remove").key("member-yes").on_press(move |s: &mut State| remove_member(s, yes.clone())),
                quiet_button(p, "Keep").key("member-no").on_press(|s: &mut State| s.account.confirm = None),
            ]);
        }
        let (role, text) =
            if member.role == Role::Admin { (Role::Member, "Make member") } else { (Role::Admin, "Make admin") };
        buttons([
            soft_button(p, if member.joined { "New sign-in link" } else { "New invite link" })
                .key("member-link")
                .on_press(move |s: &mut State| new_link(s, link.clone())),
            soft_button(p, text).key("member-role").on_press(move |s: &mut State| set_role(s, change.clone(), role)),
            quiet_button(p, "Remove")
                .key("member-remove")
                .on_press(move |s: &mut State| s.account.confirm = Some(ask.clone())),
        ])
    });
    item(line(p, Some(avatar(p, &member.name, 40.0)), &member.name, &sub, [side]), under)
}

fn invite_form(s: &State, p: &Palette) -> El {
    if s.account.form != Some(Form::Invite) {
        let open = soft_button(p, "Invite someone").key("invite").on_press(|s: &mut State| toggle(s, Form::Invite));
        return buttons([open]);
    }
    let email = input(p, "invite-email", "Email", &s.account.email, false, "name@example.com")
        .on_edit(|s: &mut State| &mut s.account.email)
        .on_submit(|s: &mut State, _| invite(s));
    let name = input(p, "invite-name", "Name", &s.account.name, false, "Name (optional)")
        .on_edit(|s: &mut State| &mut s.account.name)
        .on_submit(|s: &mut State, _| invite(s));
    let role = segments(p, &[(false, "Member"), (true, "Admin")], Some(s.account.admin), |s, on| s.account.admin = on);
    let ready = !s.account.busy && !s.account.email.text.trim().is_empty();
    col()
        .w_full()
        .pt(10.0)
        .child(row().w_full().gap(8.0).items_center().child(share(email)).child(share(name)).child(role))
        .child(buttons([
            press_if(ready, primary(p, "Invite").key("invite-send"), invite),
            quiet_button(p, "Cancel").key("invite-cancel").on_press(|s: &mut State| toggle(s, Form::Invite)),
        ]))
}

fn people(s: &State, p: &Palette) -> El {
    let list = match &s.data.members {
        Some(members) => rows(p, members.iter().map(|member| member_row(s, p, member))),
        None if s.data.loaded => super::failed::load(p, "The people did not load"),
        None => note(p, "Loading"),
    };
    let made = s.account.invite.as_ref().map(|made| {
        let web = crate::config::web_url().is_some();
        let what = match (made.emailed, web) {
            (true, _) => format!("{} got this link by email. It works once, for 7 days.", made.member.name),
            (false, true) => format!("Send this link to {}. It works once, for 7 days.", made.member.name),
            (false, false) => {
                format!("Add this code after /#invite= in your web address, and send it to {}.", made.member.name)
            }
        };
        col()
            .w_full()
            .pt(14.0)
            .gap(6.0)
            .child(copy_row(s, p, "invite-link", &invite_link(&made.code)))
            .child(note(p, what))
    });
    section(p, "People", None, [Some(list), Some(invite_form(s, p)), made].into_iter().flatten())
}

fn key_row(s: &State, p: &Palette, provider: Provider, about: &str, saved: Option<&Credential>) -> El {
    let broken = saved.and_then(|key| trouble(key, s.now));
    let key = KeyFor { provider, renew: saved.map(|key| key.id.clone()), team: true };
    let typing = s.account.form.as_ref() == Some(&Form::Key(key.clone()));
    let mut side = Vec::new();
    if (saved.is_none() || broken.is_some()) && !typing {
        let base = if saved.is_none() { soft_button(p, "Add a key") } else { primary(p, "Replace key") };
        let key = key.clone();
        side.push(
            base.key(format!("team-key-{provider:?}")).on_press(move |s: &mut State| toggle(s, Form::Key(key.clone()))),
        );
    }
    if let Some(saved) = saved {
        let id = saved.id.clone();
        if s.account.confirm.as_ref() == Some(&id) {
            side = vec![
                note(p, "Shared projects stop without a key."),
                danger(p, "Remove")
                    .key("team-key-yes")
                    .on_press(move |s: &mut State| remove_credential(s, id.clone(), true)),
                quiet_button(p, "Keep").key("team-key-no").on_press(|s: &mut State| s.account.confirm = None),
            ];
        } else {
            side.push(
                quiet_button(p, "Remove")
                    .key(format!("team-key-remove-{id}"))
                    .on_press(move |s: &mut State| s.account.confirm = Some(id.clone())),
            );
        }
    }
    let sub = match (saved, broken) {
        (None, _) => about.to_owned(),
        (Some(_), Some(text)) => text,
        (Some(_), None) => "Connected".into(),
    };
    item(line(p, Some(tile(logo(provider), 40.0)), provider_name(provider), &sub, side), key_form(s, p, &key))
}

/// "$1,204.50", or "$200" for whole dollars.
fn money(amount: f64) -> String {
    let cents = (amount * 100.0).round() as i64;
    let digits = (cents / 100).to_string();
    let mut whole = String::new();
    for (index, digit) in digits.chars().enumerate() {
        if index > 0 && (digits.len() - index).is_multiple_of(3) {
            whole.push(',');
        }
        whole.push(digit);
    }
    if cents % 100 == 0 { format!("${whole}") } else { format!("${whole}.{:02}", cents % 100) }
}

fn limit(s: &State, p: &Palette) -> El {
    let editing = s.account.form == Some(Form::Limit);
    let set = s.data.team_spend.as_ref().and_then(|spend| spend.limit_usd);
    let sub = match (&s.data.team_spend, set) {
        (None, _) if s.data.loaded => format!("The limit did not load. {}", super::failed::CHECK_CONNECTION),
        (None, _) => "Loading".into(),
        (_, None) => "No limit".into(),
        (_, Some(limit)) => {
            format!("{} a month. At the limit, shared projects stop until the next month.", money(limit.0))
        }
    };
    let open = if s.data.loaded && s.data.team_spend.is_none() {
        super::failed::again_button(p, "limit-again", crate::app::load_again)
    } else {
        quiet_button(p, if editing { "Cancel" } else { "Change" })
            .key("limit")
            .on_press(|s: &mut State| toggle(s, Form::Limit))
    };
    let form = editing.then(|| {
        let save = |s: &mut State| {
            if let Some(limit) = limit_of(&s.account.text.text) {
                save_limit(s, Some(limit));
            }
        };
        let amount = input(p, "limit-amount", "US dollars a month", &s.account.text, false, "200")
            .on_edit(|s: &mut State| &mut s.account.text)
            .on_submit(move |s: &mut State, _| save(s));
        let ready = !s.account.busy && limit_of(&s.account.text.text).is_some();
        let remove = set
            .map(|_| quiet_button(p, "Remove limit").key("limit-remove").on_press(|s: &mut State| save_limit(s, None)));
        row()
            .w_full()
            .pb(10.0)
            .gap(8.0)
            .items_center()
            .child(share(amount))
            .child(note(p, "US dollars a month"))
            .child(press_if(ready, primary(p, "Save").key("limit-save"), save))
            .children(remove)
    });
    col().w_full().child(line(p, None, "Monthly limit", &sub, [open])).children(form)
}

fn shared(s: &State, p: &Palette) -> El {
    let keys = KEYS.iter().flat_map(|&(provider, about)| {
        let saved: Vec<_> = s.data.team_credentials.iter().filter(|key| key.provider == provider).collect();
        if saved.is_empty() {
            vec![key_row(s, p, provider, about, None)]
        } else {
            saved.into_iter().map(|key| key_row(s, p, provider, about, Some(key))).collect()
        }
    });
    section(
        p,
        "Shared projects",
        None,
        [
            note(p, "Shared projects run on these API keys, never on one person's subscription."),
            rows(p, keys.chain([limit(s, p)])),
        ],
    )
}

fn cost(s: &State, p: &Palette) -> Option<El> {
    let spend = s.data.team_spend.as_ref().filter(|spend| spend.total_usd.0 > 0.0 || !spend.people.is_empty())?;
    let total = line(p, None, "All shared projects", "", [note(p, money(spend.total_usd.0))]);
    let people = spend.people.iter().map(|person| line(p, None, &person.name, "", [note(p, money(person.cost_usd.0))]));
    Some(section(p, "Cost this month", None, [rows(p, std::iter::once(total).chain(people))]))
}

pub fn view(s: &State, p: &Palette) -> El {
    if s.data.me.as_ref().is_some_and(|me| me.role != Role::Admin) {
        return page("team-page", [note(p, "Only an admin of this Farstep can see this page.")]);
    }
    // A key's failure shows in its own form.
    let typing = matches!(s.account.form, Some(Form::Key(_)));
    let failed = s.account.notice.as_ref().filter(|_| !typing).map(|notice| bad(p, notice));
    let web = note(p, "Sign-in with GitHub or Google and the web addresses are set up on the web, in Settings > Team.");
    page("team-page", failed.into_iter().chain([people(s, p), shared(s, p)]).chain(cost(s, p)).chain([web]))
}

#[cfg(test)]
mod tests {
    use super::money;

    #[test]
    fn money_reads_like_the_web_app() {
        assert_eq!([money(200.0), money(48.306), money(1204567.5)], ["$200", "$48.31", "$1,204,567.50"]);
    }
}
