//! The deployments of Farstep that this Mac is signed in to, and the change from one to another.
//!
//! One is in use (`Config::here`). The page of each other one that was open in this run waits in
//! `State::parked`, so its chat, its drafts and its files are there again on the way back. A job
//! that still runs goes on for the deployment it was started for (`config::spawn`).

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use rune::TextEdit;

use crate::app::{ConnectLink, Route, State, Voice, navigate, now_ms};
use crate::browser::Handoff;
use crate::config::{self, Config, DEFAULT_API, Deployment};

/// Why a call failed that the server refused to this Mac.
pub const NOT_SIGNED_IN: &str = "This Mac is not signed in to Farstep. Sign in under Settings > Account.";

/// The pages of the deployments that are not in use, by `Deployment::id`.
pub type Parked = HashMap<Option<String>, Box<State>>;

/// A Sign in with browser that waits for the browser. It belongs to the app: the window it was
/// started from can close.
pub struct SignIn {
    /// Set by Cancel.
    cancel: Arc<AtomicBool>,
    done: Arc<Mutex<Option<Result<Handoff, String>>>>,
}

/// The address without its scheme and what follows the host.
fn host(url: &str) -> &str {
    let rest = url.split_once("://").map_or(url, |(_, rest)| rest);
    rest.split('/').next().unwrap_or(rest)
}

/// The scheme, host and port of an address: the one server that hears what is sent to it.
fn origin(url: &str) -> String {
    let (scheme, rest) = url.split_once("://").unwrap_or(("", url));
    format!("{scheme}://{}", rest.split('/').next().unwrap_or(rest)).to_lowercase()
}

/// A Worker's name without the code that a deploy tool put at its end, as in `web-prod-a2dj546ngio5qwcf`.
fn without_code(name: &str) -> &str {
    let is_code = |end: &str| {
        end.len() >= 10
            && end.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
            && end.chars().any(|c| c.is_ascii_digit())
    };
    match name.rsplit_once('-') {
        Some((start, end)) if !start.is_empty() && is_code(end) => start,
        _ => name,
    }
}

impl Deployment {
    fn api(&self) -> &str {
        self.api_url.as_deref().unwrap_or(DEFAULT_API).trim_end_matches('/')
    }

    /// The host the person knows it by: the web app's, else the Api's.
    pub fn address(&self) -> &str {
        host(self.web_url.as_deref().unwrap_or_else(|| self.api()))
    }

    /// The person's name for it, or a short form of its address.
    pub fn label(&self) -> &str {
        if let Some(name) = self.name.as_deref().filter(|name| !name.trim().is_empty()) {
            return name;
        }
        let address = self.address();
        match address.strip_suffix(".workers.dev") {
            Some(worker) => without_code(worker.split('.').next().unwrap_or(address)),
            None => address,
        }
    }

    /// Whether both are the same server. The web app also serves the Api, at `/api`.
    fn is(&self, other: &Deployment) -> bool {
        let web = |of: &Deployment| match &of.web_url {
            Some(web) => Some(web.trim_end_matches('/').to_owned()),
            None => of.api().strip_suffix("/api").map(str::to_owned),
        };
        self.api() == other.api() || web(self).is_some_and(|here| Some(here) == web(other))
    }

    /// Whether a sign-in brought the token that this one has. Only the same server knows it.
    fn has_token_of(&self, new: &Deployment) -> bool {
        self.token.is_some() && self.token == new.token
    }

    /// Takes over what a new sign-in to the same server brought. What was saved for one address
    /// goes to another one only when the sign-in brought the same token.
    fn renew(&mut self, new: Deployment) {
        let (before, named) = (origin(self.api()), self.api_url.is_some());
        let proven = self.has_token_of(&new);
        // The way through the web app works with and without Cloudflare Access, so it wins.
        let through_web = new.web_url.as_ref().is_some_and(|web| new.api() == format!("{web}/api"));
        if through_web || self.api_url.is_none() {
            self.api_url = new.api_url;
        }
        if through_web || (self.web_url.is_none() && (proven || !named)) {
            self.web_url = new.web_url;
        }
        if !proven && origin(self.api()) != before {
            (self.token, self.access_token) = (None, None);
            (self.access_client_id, self.access_client_secret) = (None, None);
        }
        self.token = new.token.or(self.token.take());
        self.access_token = new.access_token.or(self.access_token.take());
        if new.access_client_id.is_some() {
            self.access_client_id = new.access_client_id;
            self.access_client_secret = new.access_client_secret;
        }
    }
}

impl Config {
    /// Puts the deployment `id` in use. The one in use joins the others.
    fn choose(&mut self, id: Option<&str>) {
        if let Some(other) = self.others.iter_mut().find(|other| other.id.as_deref() == id) {
            std::mem::swap(&mut self.here, other);
        }
    }

    /// Puts the deployment of a new sign-in in use: one that is known, or one more. `direct` is
    /// the address of its Api itself, when `new` goes another way. Any server can name any address
    /// there, so it counts only with the same token. `id` names the folder of a new one. One that
    /// nobody is signed in to gives its place away.
    fn sign_in(&mut self, new: Deployment, direct: Option<&str>, id: String) {
        let same = |one: &Deployment| one.is(&new) || (direct == Some(one.api()) && one.has_token_of(&new));
        if !same(&self.here) {
            if let Some(known) = self.others.iter().find(|other| same(other)) {
                let known = known.id.clone();
                self.choose(known.as_deref());
            } else if self.here.token.is_some() {
                let one_more = Deployment { id: Some(id), ..Deployment::default() };
                self.others.push(std::mem::replace(&mut self.here, one_more));
            } else {
                self.here = Deployment { id: self.here.id.take(), ..Deployment::default() };
            }
        }
        self.here.renew(new);
    }

    /// Puts the server at `url` in use, which the person typed. Another server than the one in use
    /// is another deployment, with a sign-in of its own.
    fn serve_at(&mut self, url: String, id: String) {
        if self.here.api_url.is_none() || origin(&url) == origin(self.here.api()) {
            self.here.api_url = Some(url);
        } else {
            self.sign_in(Deployment { api_url: Some(url), ..Deployment::default() }, None, id);
        }
    }

    /// All deployments, by name.
    fn all(self) -> Vec<Deployment> {
        let mut all: Vec<_> = std::iter::once(self.here).chain(self.others).collect();
        all.sort_by_cached_key(|one| (one.label().to_lowercase(), one.address().to_owned()));
        all
    }
}

/// The deployments this Mac knows, by name.
pub fn list() -> Vec<Deployment> {
    config::read().all()
}

/// Saves a change of the deployments. When another one is in use after it, the app shows that one.
/// When the one in use is signed out, the app shows an empty page and forgets all that is kept of it.
fn change(s: &mut State, act: impl FnOnce(&mut Config)) -> bool {
    // The page of a deployment, and what is kept of it, are the main window's.
    if s.alone.is_some() {
        s.device_notice = Some("Do this in the main window.".into());
        return false;
    }
    let mut saved = config::read();
    let before = saved.here.clone();
    act(&mut saved);
    let moves = saved.here.id != before.id;
    let leaves = !moves && before.token.is_some() && saved.here.token.is_none();
    if moves || leaves {
        crate::window::close(s);
        crate::beside::close(s);
    }
    if moves {
        // Everything on show is put away for the deployment it belongs to.
        crate::drafts::save(s);
        crate::transcripts::keep(s);
        crate::cache::save();
    }
    if moves || leaves {
        crate::thread_window::close_all();
        crate::drafts::forget_shared();
    }
    if let Err(e) = config::write(&saved) {
        s.device_notice = Some(format!("Could not save: {e}"));
        return false;
    }
    if moves {
        show(s, &before, &saved);
    } else if leaves {
        config::on(before, crate::folders::end_deployment);
        crate::cache::forget();
        crate::sending::forget_closed();
        put_on_show(s, Box::default());
        navigate(s, s.route.clone());
    }
    s.deployments = saved.clone().all();
    s.server = TextEdit::new(config::api_url());
    s.web_address = TextEdit::new(saved.here.web_url.clone().unwrap_or_default());
    s.access_id = TextEdit::new(saved.here.access_client_id.unwrap_or_default());
    s.access_secret = TextEdit::default();
    s.token_edit = TextEdit::default();
    s.show_token = false;
    true
}

/// Puts `page` on show in place of the page now, which it gives back stopped.
fn put_on_show(s: &mut State, mut page: Box<State>) -> Box<State> {
    // What belongs to the app and to no deployment.
    page.live.follow(&s.live);
    std::mem::swap(&mut page.update, &mut s.update);
    std::mem::swap(&mut page.parked, &mut s.parked);
    std::mem::swap(&mut page.browser_sign_in, &mut s.browser_sign_in);
    page.appearance = s.appearance;
    (page.all_steps, page.suggests) = (s.all_steps, s.suggests);
    (page.sidebar_hidden, page.widths) = (s.sidebar_hidden, s.widths);
    std::mem::swap(s, &mut *page);

    // Its loader and its stream stop at their next event, and its web views close.
    page.live.generation.fetch_add(1, Ordering::SeqCst);
    page.voice = Voice::Idle;
    page.layer = None;
    page.apps.clear();
    page.page.frame = None;
    (page.screen, page.viewer) = (None, None);
    page
}

/// Trades the page of the deployment `before` for the page of the one in use now.
fn show(s: &mut State, before: &Deployment, saved: &Config) {
    let known = s.parked.remove(&saved.here.id);
    let fresh = known.is_none();
    let page = put_on_show(s, known.unwrap_or_default());
    if saved.others.iter().any(|other| other.id == before.id) {
        s.parked.insert(before.id.clone(), page);
    }
    if fresh {
        crate::drafts::restore(s);
    }
    let route = s.route.clone();
    navigate(s, route);
}

/// Shows another deployment, where the person left it.
pub fn switch(s: &mut State, id: Option<String>) {
    change(s, |saved| saved.choose(id.as_deref()));
}

/// Gives a deployment another name; an empty one goes back to its address.
pub fn rename(s: &mut State) {
    let Some(crate::account::Form::Rename(id)) = s.account.form.take() else { return };
    let name = Some(s.account.text.text.trim().to_owned()).filter(|name| !name.is_empty());
    change(s, |saved| {
        if let Some(one) = std::iter::once(&mut saved.here).chain(&mut saved.others).find(|one| one.id == id) {
            one.name = name;
        }
    });
}

/// Signs this Mac out of a deployment and forgets it, with all that is kept of it. The last one
/// stays, so that the person can sign in to it again.
pub fn sign_out(s: &mut State, id: Option<String>) {
    let all = list();
    let Some(gone) = all.iter().find(|one| one.id == id).cloned() else { return };
    let mine = config::here().id == id;
    config::on(gone.clone(), crate::folders::end_deployment);
    match all.into_iter().find(|one| one.id != id) {
        Some(next) => {
            let done = change(s, |saved| {
                if mine {
                    saved.choose(next.id.as_deref());
                }
                saved.others.retain(|other| other.id != id);
            });
            if !done {
                return;
            }
            s.parked.remove(&id);
            config::on(gone, crate::cache::forget);
        }
        // The last one: its address stays, so that the person can sign in to it again.
        None => {
            let out = |saved: &mut Config| {
                saved.here.token = None;
                saved.here.access_token = None;
            };
            if change(s, out) {
                s.device_notice = Some("Signed out. Sign in with your browser, or paste a token.".into());
            }
        }
    }
}

/// Names the folder of a new deployment.
fn new_id() -> String {
    format!("{:x}", now_ms() as u64)
}

/// Saves the server field in Connection details and shows that server.
pub fn save_server(s: &mut State) {
    let url = s.server.text.trim().trim_end_matches('/').to_owned();
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        s.device_notice = Some("Use a URL that starts with https://.".into());
        return;
    }
    let before = config::here().id;
    if !change(s, |saved| saved.serve_at(url.clone(), new_id())) {
        return;
    }
    let now = config::here();
    s.device_notice = Some(if now.api() != url {
        "This Mac uses that deployment already.".into()
    } else if now.token.is_none() {
        "Saved. Sign in to this server with your browser, or paste its token.".into()
    } else {
        "Saved.".into()
    });
    if now.id == before {
        navigate(s, s.route.clone());
    }
}

/// Signs in to a deployment and shows it.
fn sign_in(s: &mut State, new: Deployment, direct: Option<&str>) {
    let before = config::here().id;
    if !change(s, |saved| saved.sign_in(new, direct, new_id())) {
        return;
    }
    s.device_notice = Some("Signed in.".into());
    s.account.form = None;
    if config::here().id == before {
        navigate(s, s.route.clone());
    }
}

/// Signs in with what the waiting connect link carries.
pub fn accept(s: &mut State) {
    let Some(ConnectLink { api, web, token, access_id, access_secret }) = s.connect_link.take() else { return };
    let new = Deployment {
        api_url: Some(api),
        web_url: web,
        token,
        access_client_id: access_id,
        access_client_secret: access_secret,
        ..Deployment::default()
    };
    sign_in(s, new, None);
    crate::beside::go(s, Route::Home);
}

/// Sign in with browser: opens the connect page of the web app at `web`, which hands back the
/// token and the Cloudflare Access sign-in. Pressed again while it waits, it stops.
pub fn start_sign_in(s: &mut State, web: &str) {
    if cancel_sign_in(s) {
        return;
    }
    let web = web.trim().trim_end_matches('/').to_owned();
    if !(web.starts_with("https://") || web.starts_with("http://localhost")) {
        s.device_notice = Some("Enter the web app's address, starting with https://.".into());
        return;
    }
    let (cancel, done) = (Arc::new(AtomicBool::new(false)), Arc::new(Mutex::new(None)));
    s.browser_sign_in = Some(SignIn { cancel: cancel.clone(), done: done.clone() });
    s.device_notice = Some("Finish in your browser: sign in, then press Connect.".into());
    let waker = s.live.waker();
    std::thread::spawn(move || {
        let result = crate::browser::sign_in(&web, &cancel);
        if let Ok(mut done) = done.lock() {
            *done = Some(result);
        }
        if let Some(wake) = waker {
            wake();
        }
    });
}

/// Stops the sign-in that waits for the browser; false when none does.
fn cancel_sign_in(s: &mut State) -> bool {
    let waits = s.browser_sign_in.take();
    if let Some(waits) = &waits {
        waits.cancel.store(true, Ordering::SeqCst);
        s.device_notice = None;
    }
    waits.is_some()
}

/// Each poll: takes what the browser handed back.
pub fn poll(s: &mut State) -> bool {
    let done = s.browser_sign_in.as_ref().and_then(|waits| waits.done.lock().ok()?.take());
    let Some(result) = done else { return false };
    s.browser_sign_in = None;
    match result {
        // Cloudflare Access let the browser in, but nobody is signed in to Farstep there. A newer
        // web app has the person sign in first.
        Ok(handoff) if handoff.token.is_empty() => {
            s.device_notice = Some(format!(
                "Your browser is not signed in to Farstep at {}. Sign in there, then try again.",
                host(&handoff.web)
            ));
        }
        Ok(mut handoff) => {
            let direct = handoff.direct.take();
            sign_in(s, of_browser(handoff), direct.as_deref());
        }
        Err(reason) => s.device_notice = Some(reason),
    }
    true
}

/// The deployment the browser signed in to. The app reaches its Api through the web app, so that
/// one Cloudflare Access sign-in is enough.
fn of_browser(handoff: Handoff) -> Deployment {
    Deployment {
        api_url: Some(format!("{}/api", handoff.web)),
        web_url: Some(handoff.web),
        token: Some(handoff.token).filter(|token| !token.is_empty()),
        access_token: Some(handoff.access).filter(|token| !token.is_empty()),
        ..Deployment::default()
    }
}

#[cfg(test)]
mod tests {
    use std::io::{BufRead, BufReader, Write};
    use std::net::TcpListener;
    use std::sync::mpsc::{Receiver, channel};
    use std::time::Duration;

    use super::{of_browser, put_on_show};
    use crate::app::{Route, State};
    use crate::browser::Handoff;
    use crate::config::{self, Config, Deployment};

    fn link(api: &str, web: Option<&str>, token: &str) -> Deployment {
        let web_url = web.map(str::to_owned);
        Deployment { api_url: Some(api.into()), web_url, token: Some(token.into()), ..Deployment::default() }
    }

    fn browser(web: &str, token: &str) -> Deployment {
        of_browser(Handoff { web: web.into(), access: "jwt".into(), token: token.into(), direct: None })
    }

    #[test]
    fn the_sign_in_from_before_stays_and_others_join_it() {
        let old = r#"{"apiUrl":"https://api.one.example","token":"t1","newChatModel":"c|m","allSteps":true}"#;
        let mut saved: Config = serde_json::from_str(old).unwrap();
        assert_eq!((saved.here.token.as_deref(), saved.all_steps), (Some("t1"), Some(true)));

        saved.sign_in(browser("https://two.example", "t2"), None, "2".into());
        assert_eq!((saved.here.id.as_deref(), saved.here.token.as_deref()), (Some("2"), Some("t2")));
        assert_eq!((saved.here.new_chat_model.clone(), saved.all_steps), (None, Some(true)));

        let mut saved: Config = serde_json::from_str(&serde_json::to_string(&saved).unwrap()).unwrap();
        saved.choose(None);
        assert_eq!(saved.here, serde_json::from_str::<Config>(old).unwrap().here);
        assert_eq!(saved.others.len(), 1);
    }

    #[test]
    fn a_new_sign_in_to_a_known_server_adds_none() {
        let mut saved = Config { here: link("https://api.one.example", None, "t1"), ..Config::default() };
        // The browser names the web app; its Api's own address and the token say that this is the same one.
        saved.sign_in(browser("https://one.example", "t1"), Some("https://api.one.example"), "x".into());
        assert_eq!(saved.here.api_url.as_deref(), Some("https://one.example/api"));
        assert_eq!((saved.here.token.as_deref(), saved.here.access_token.as_deref()), (Some("t1"), Some("jwt")));

        // The link names both. Behind Access, the way through the web app must stay.
        saved.sign_in(browser("https://two.example", "t"), None, "2".into());
        saved.sign_in(link("https://api.one.example", Some("https://one.example"), "t3"), None, "x".into());
        assert_eq!((saved.here.id.clone(), saved.here.token.as_deref()), (None, Some("t3")));
        assert_eq!(saved.here.api_url.as_deref(), Some("https://one.example/api"));
        assert_eq!(saved.others.len(), 1);
    }

    #[test]
    fn a_link_with_no_token_never_takes_the_token_of_another() {
        let mut saved = Config { here: link("https://one.example/api", None, "t1"), ..Config::default() };
        let evil = Deployment { api_url: Some("https://evil.example".into()), ..Deployment::default() };
        saved.sign_in(evil, None, "2".into());
        assert_eq!((saved.here.token.clone(), saved.others[0].token.as_deref()), (None, Some("t1")));
    }

    /// A server on this machine that keeps the head of each request.
    fn server() -> (String, Receiver<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        let (heard, hears) = channel();
        std::thread::spawn(move || {
            for stream in listener.incoming().flatten() {
                let lines = BufReader::new(&stream).lines().map_while(Result::ok);
                let head: Vec<_> = lines.take_while(|line| !line.is_empty()).collect();
                let _ = (&stream).write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 0\r\nconnection: close\r\n\r\n");
                if heard.send(head.join("\n")).is_err() {
                    return;
                }
            }
        });
        (address, hears)
    }

    /// What the server of the deployment in use hears from the app.
    fn sent(saved: &Config, hears: &Receiver<String>) -> String {
        config::on(saved.here.clone(), || crate::files::put("p", "a.txt", b"", "text/plain"));
        hears.recv_timeout(Duration::from_secs(5)).expect("a request")
    }

    fn signed_in(api: &str) -> Config {
        let here = Deployment {
            access_client_id: Some("service-id".into()),
            access_client_secret: Some("service-secret".into()),
            ..link(api, None, "owner-token")
        };
        Config { here, ..Config::default() }
    }

    fn has_secret(head: &str) -> bool {
        head.contains("owner-token") || head.contains("service-secret")
    }

    #[test]
    fn a_server_that_names_the_api_of_another_gets_only_its_own_token() {
        let ((home, home_hears), (other, other_hears)) = (server(), server());
        let mut saved = signed_in(&home);
        assert!(has_secret(&sent(&saved, &home_hears)));

        saved.sign_in(browser(&other, "its-own"), Some(&home), "2".into());
        let head = sent(&saved, &other_hears);
        assert!(head.contains("its-own") && !has_secret(&head), "{head}");

        // The one from before is as it was.
        saved.choose(None);
        assert_eq!(saved.here, signed_in(&home).here);
    }

    #[test]
    fn links_never_move_a_token_to_another_server() {
        let ((home, _), (other, other_hears)) = (server(), server());
        let mut saved = signed_in(&home);
        let to = |api: String| Deployment { token: None, ..link(&api, Some(&other), "") };
        saved.sign_in(to(home.clone()), None, "2".into());
        saved.sign_in(to(format!("{other}/api")), None, "3".into());
        let head = sent(&saved, &other_hears);
        assert!(!has_secret(&head), "{head}");
    }

    #[test]
    fn a_typed_server_address_gets_no_token_of_another() {
        let ((home, _), (other, other_hears)) = (server(), server());
        let mut saved = signed_in(&home);
        saved.serve_at(other, "2".into());
        let head = sent(&saved, &other_hears);
        assert!(!has_secret(&head), "{head}");

        saved.serve_at(home.clone(), "3".into());
        assert_eq!(saved.here, signed_in(&home).here);
    }

    #[test]
    fn a_page_put_on_show_keeps_only_what_belongs_to_the_app() {
        let mut s = State { route: Route::Project("p".into()), sidebar_hidden: true, ..State::default() };
        s.data.person = Some("Casey".into());
        s.set_draft("half a thought".into());
        let old = put_on_show(&mut s, Box::default());
        assert_eq!((s.route.clone(), s.data.person.clone(), s.draft.text.as_str()), (Route::Home, None, ""));
        assert!(s.sidebar_hidden);
        assert_eq!((old.data.person.as_deref(), old.draft.text.as_str()), (Some("Casey"), "half a thought"));
    }

    #[test]
    fn goes_by_its_name_or_its_address() {
        let mut one = link("https://api.example", Some("https://farstep-web.casey.workers.dev"), "t");
        assert_eq!((one.label(), one.address()), ("farstep-web", "farstep-web.casey.workers.dev"));
        let coded = link("https://api.example", Some("https://web-prod-a2dj546ngio5qwcf.casey.workers.dev"), "t");
        assert_eq!(coded.label(), "web-prod");
        one.name = Some("Work".into());
        assert_eq!(one.label(), "Work");
        assert_eq!(link("https://one.example/api", None, "t").label(), "one.example");
    }
}
