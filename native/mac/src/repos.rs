//! Choosing a repository from GitHub (`Repositories.ts`): the repositories the GitHub App may
//! use, a lookup by name, and the branches of the ones that were picked.

use std::sync::Arc;
use std::time::Duration;

use rune::{TextEdit, Tx};

use crate::app::{Route, State, Update, now_ms, run_job, run_jobs};
use crate::generated::contract::{
    EmptyPayload, FindGitHubRepo, FindGitHubRepoPayload, GetGitHub, GetMe, GitHubLookup, GitHubRepositories,
    GitHubRepository, GitHubStatus, ListGitHubBranches, ListGitHubRepos, Repository, RepositoryHost, Role,
    StartGitHubApp, StartGitHubAppPayload,
};
use crate::integrations::{default_app_name, error_text, login_problem};
use crate::layer::{Layer, marked};

/// More rows than this are not read by anyone: the person types instead.
const SHOWN: usize = 60;

/// How often the GitHub connection is read again while the person is away making it.
const AGAIN: Duration = Duration::from_secs(5);

/// Making the GitHub App, when there is none.
#[derive(Debug, Clone, PartialEq)]
pub enum Start {
    /// Not known yet, or the link is on its way.
    Waiting,
    /// Only an admin makes the App.
    NotAdmin,
    /// The page on GitHub that makes it.
    Ready(String),
    Failed,
}

/// What a lookup by name said.
#[derive(Debug, Clone, PartialEq)]
pub enum Lookup {
    Looking,
    /// `None`: GitHub does not show such a repository.
    Said(Option<GitHubLookup>),
    Failed(String),
}

/// The open list of repositories.
#[derive(Debug, Clone, PartialEq)]
pub struct Picker {
    pub query: TextEdit,
    /// The words typed, and the row the arrows went to with those words.
    marked: (String, usize),
    /// The GitHub connection: `None` while it loads.
    pub github: Option<Result<GitHubStatus, ()>>,
    /// The App's repositories: `None` while they load.
    pub repos: Option<Result<GitHubRepositories, ()>>,
    pub start: Start,
    /// The owner/name that was looked up, with the words typed then.
    find: Option<(String, String, Lookup)>,
    /// The loader stops when the list closes.
    alive: Arc<()>,
}

/// What the loader of an open list sends.
pub enum News {
    GitHub(Result<GitHubStatus, ()>),
    Repos(Result<GitHubRepositories, ()>),
    Start(Start),
    Found(String, Lookup),
}

/// The owner/name in what a person typed or pasted; a GitHub address also works (`slugIn`).
pub fn slug_in(text: &str) -> Option<String> {
    let mut path = text.trim();
    let lower = path.to_ascii_lowercase();
    let hosts = ["https://", "http://", ""]
        .into_iter()
        .flat_map(|scheme| ["www.github.com/", "github.com/"].into_iter().map(move |host| format!("{scheme}{host}")));
    if let Some(prefix) = hosts.chain(["git@github.com:".to_owned()]).find(|prefix| lower.starts_with(prefix)) {
        path = &path[prefix.len()..];
    }
    let path = path.split(['?', '#']).next().unwrap_or_default();
    let mut parts = path.split('/');
    let (owner, name) = (parts.next()?, parts.next()?);
    let name = name.strip_suffix(".git").unwrap_or(name);
    let plain = |c: char| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-');
    let named = name.chars().all(plain) && name.chars().any(|c| c != '.');
    (login_problem(owner).is_none() && named).then(|| format!("{owner}/{name}"))
}

fn same(a: &str, b: &str) -> bool {
    a.eq_ignore_ascii_case(b)
}

/// A repository on GitHub, and not one stored in Farstep (`repositoryHost`).
pub fn on_github(repo: &Repository) -> bool {
    !matches!(repo.host, Some(RepositoryHost::Farstep))
}

/// The rows of the list.
pub struct Rows<'a> {
    pub repos: Vec<&'a GitHubRepository>,
    /// A whole name that the list does not have: GitHub may know it.
    pub unknown: Option<String>,
    /// The row that Return picks.
    pub index: usize,
}

impl Rows<'_> {
    pub fn count(&self) -> usize {
        self.repos.len() + usize::from(self.unknown.is_some())
    }
}

impl Picker {
    fn new() -> Self {
        Self {
            query: TextEdit::default(),
            marked: Default::default(),
            github: None,
            repos: None,
            start: Start::Waiting,
            find: None,
            alive: Arc::new(()),
        }
    }

    /// The App is installed somewhere.
    pub fn connected(&self) -> bool {
        matches!(&self.github, Some(Ok(status)) if !status.installations.is_empty())
    }

    /// The lookup for what is typed now, with the name it looked for.
    pub fn lookup(&self) -> Option<(&str, &Lookup)> {
        self.find.as_ref().filter(|(_, typed, _)| *typed == self.query.text).map(|(slug, _, said)| (&**slug, said))
    }

    pub fn rows(&self) -> Rows<'_> {
        let listed = match &self.repos {
            Some(Ok(listed)) => listed.repositories.as_slice(),
            _ => &[],
        };
        let has = |slug: &str| listed.iter().any(|repo| same(&repo.slug, slug));
        let typed = slug_in(&self.query.text);
        let words = typed.as_deref().unwrap_or(&self.query.text).to_lowercase();
        let found = match self.lookup() {
            Some((_, Lookup::Said(Some(found)))) if !has(&found.repository.slug) => Some(&found.repository),
            _ => None,
        };
        let repos: Vec<_> = match found {
            Some(repo) => vec![repo],
            None => (listed.iter())
                .filter(|repo| {
                    let text = format!("{} {}", repo.slug, repo.description.as_deref().unwrap_or("")).to_lowercase();
                    words.split_whitespace().all(|word| text.contains(word))
                })
                .take(SHOWN)
                .collect(),
        };
        let loading = self.github.is_none() || (self.connected() && self.repos.is_none());
        let unknown = typed.filter(|slug| self.lookup().is_none() && !loading && !has(slug));
        let mut rows = Rows { repos, unknown, index: 0 };
        rows.index = marked(&self.query, &self.marked).min(rows.count().saturating_sub(1));
        rows
    }

    /// Moves the mark in the list.
    pub fn step(&mut self, down: bool) {
        let (at, last) = {
            let rows = self.rows();
            (rows.index, rows.count().saturating_sub(1))
        };
        self.marked = (self.query.text.clone(), if down { (at + 1).min(last) } else { at.saturating_sub(1) });
    }

    pub fn take(&mut self, news: News) {
        match news {
            // A read that failed changes nothing that is known.
            News::GitHub(Err(())) if matches!(self.github, Some(Ok(_))) => {}
            News::GitHub(status) => self.github = Some(status),
            News::Repos(repos) => self.repos = Some(repos),
            News::Start(start) => self.start = start,
            News::Found(slug, said) => {
                if let Some((asked, _, answer)) = &mut self.find
                    && *asked == slug
                {
                    *answer = said;
                }
            }
        }
    }
}

/// The list that is open: the New project dialog's, or the one on Project settings.
pub fn picker(s: &mut State) -> Option<&mut Picker> {
    match &mut s.layer {
        Some(Layer::NewProject(form)) => form.picker.as_mut(),
        _ => s.repo_picker.as_mut(),
    }
}

/// The field over the open list.
pub fn query(s: &mut State) -> &mut TextEdit {
    match (&mut s.layer, &mut s.repo_picker) {
        (Some(Layer::NewProject(form)), _) if form.picker.is_some() => {
            form.picker.as_mut().map_or(&mut s.unused_edit, |picker| &mut picker.query)
        }
        (_, Some(picker)) => &mut picker.query,
        _ => &mut s.unused_edit,
    }
}

/// The repositories the project has already.
pub fn taken(s: &State) -> &[Repository] {
    match &s.layer {
        Some(Layer::NewProject(form)) => &form.repos,
        _ => &s.project_repos,
    }
}

pub fn is_taken(repos: &[Repository], slug: &str) -> bool {
    repos.iter().any(|repo| same(&repo.slug, slug))
}

/// Opens the list and loads it. While GitHub is not connected it looks again, because the
/// person comes back from GitHub to this list.
pub fn open(s: &mut State, tx: &mut Tx) {
    let new = Picker::new();
    let alive = Arc::downgrade(&new.alive);
    match &mut s.layer {
        Some(Layer::NewProject(form)) => form.picker = Some(new),
        _ => s.repo_picker = Some(new),
    }
    tx.focus("repo-query", false);
    run_jobs(s, move |client, send| {
        let send = |news| send(Update::Repos(news));
        let mut asked = false;
        loop {
            let status = client.call::<GetGitHub>(&EmptyPayload {}).map_err(drop);
            let connected = status.as_ref().is_ok_and(|status| !status.installations.is_empty());
            let no_app = status.as_ref().is_ok_and(|status| status.app.is_none());
            if !send(News::GitHub(status)) {
                return;
            }
            if connected {
                send(News::Repos(client.call::<ListGitHubRepos>(&EmptyPayload {}).map_err(drop)));
                return;
            }
            if no_app && !asked {
                asked = true;
                send(News::Start(start(client)));
            }
            let waits = Duration::from_millis(250);
            for _ in 0..AGAIN.as_millis() / waits.as_millis() {
                std::thread::sleep(waits);
                if alive.upgrade().is_none() {
                    return;
                }
            }
        }
    });
}

/// The link that makes the App: it is there before the click, so that the click opens GitHub.
fn start(client: &crate::rpc::Client) -> Start {
    match client.call::<GetMe>(&()) {
        Ok(me) if me.member.role == Role::Admin => {
            let payload = StartGitHubAppPayload { name: default_app_name(now_ms()), organization: None };
            client.call::<StartGitHubApp>(&payload).map_or(Start::Failed, |page| Start::Ready(page.url))
        }
        Ok(_) => Start::NotAdmin,
        Err(_) => Start::Failed,
    }
}

pub fn close(s: &mut State) {
    match &mut s.layer {
        Some(Layer::NewProject(form)) => form.picker = None,
        _ => s.repo_picker = None,
    }
}

/// Looks for a name on all of GitHub.
pub fn find(s: &mut State, slug: String) {
    let Some(picker) = picker(s) else { return };
    picker.find = Some((slug.clone(), picker.query.text.clone(), Lookup::Looking));
    run_job(s, move |client| {
        let said = client.call::<FindGitHubRepo>(&FindGitHubRepoPayload { slug: slug.clone() });
        let said = said.map_or_else(|e| Lookup::Failed(error_text(e, "GitHub could not be read.")), Lookup::Said);
        Update::Repos(News::Found(slug, said))
    });
}

/// Return: the marked repository, or the lookup of what is typed.
pub fn pick_marked(s: &mut State) {
    let Some(picker) = picker(s) else { return };
    let rows = picker.rows();
    let repo = rows.repos.get(rows.index).map(|repo| (repo.slug.clone(), repo.default_branch.clone()));
    let unknown = rows.unknown.clone();
    match (repo, unknown) {
        (Some((slug, branch)), _) => pick(s, slug, branch),
        (None, Some(slug)) => find(s, slug),
        (None, None) => {}
    }
}

/// Adds a repository to the project and closes the list.
pub fn pick(s: &mut State, slug: String, branch: String) {
    if is_taken(taken(s), &slug) {
        return;
    }
    let repo = Repository { slug: slug.clone(), default_branch: branch, host: None };
    match &mut s.layer {
        Some(Layer::NewProject(form)) => form.add(repo),
        _ => s.project_repos.push(repo),
    }
    close(s);
    read_branches(s, slug);
}

fn list(s: &mut State) -> &mut Vec<Repository> {
    match &mut s.layer {
        Some(Layer::NewProject(form)) => &mut form.repos,
        _ => &mut s.project_repos,
    }
}

pub fn remove(s: &mut State, slug: &str) {
    list(s).retain(|repo| repo.slug != slug);
}

pub fn set_branch(s: &mut State, slug: &str, branch: &str) {
    if let Some(repo) = list(s).iter_mut().find(|repo| repo.slug == slug) {
        repo.default_branch = branch.to_owned();
    }
}

/// Reads a repository's branches once, for its menu.
pub fn read_branches(s: &mut State, slug: String) {
    if s.branches.contains_key(&slug) {
        return;
    }
    run_job(s, move |client| {
        let names = client.call::<ListGitHubBranches>(&FindGitHubRepoPayload { slug: slug.clone() });
        Update::Branches(slug, names.ok())
    });
}

/// Project settings shows its repositories: their menus need the branches.
pub fn read_all_branches(s: &mut State) {
    if let Route::ProjectSettings(_) = s.route {
        let slugs: Vec<_> = s.project_repos.iter().filter(|repo| on_github(repo)).map(|r| r.slug.clone()).collect();
        for slug in slugs {
            read_branches(s, slug);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_owner_and_name_as_the_contract_does() {
        assert_eq!(slug_in(" acme/app ").as_deref(), Some("acme/app"));
        let page = "https://github.com/acme/app.js/tree/main/src?tab=readme";
        assert_eq!(slug_in(page).as_deref(), Some("acme/app.js"));
        assert_eq!(slug_in("git@github.com:acme/app.git").as_deref(), Some("acme/app"));
        for other in ["acme", "acme/", "acme/..", "https://gitlab.com/acme/app"] {
            assert_eq!(slug_in(other), None);
        }
    }

    #[test]
    fn a_name_the_list_lacks_is_looked_up() {
        let repo = |slug: &str| GitHubRepository {
            slug: slug.into(),
            default_branch: "main".into(),
            private: false,
            description: Some("Tide times".into()),
            pushed_at: None,
        };
        let mut picker = Picker::new();
        picker.github = serde_json::from_str(
            r#"{"installations":[{"id":1,"account":"acme","accountType":"User","repositorySelection":"all",
                "manageUrl":"","suspended":false}],"apiUrl":""}"#,
        )
        .ok()
        .map(Ok);
        let listed = vec![repo("acme/app"), repo("acme/web")];
        picker.repos = Some(Ok(GitHubRepositories { repositories: listed, truncated: vec![], failed: vec![] }));
        assert_eq!(picker.rows().count(), 2);
        picker.step(true);
        picker.step(true);
        assert_eq!(picker.rows().index, 1);

        picker.query = TextEdit::new("tide WEB");
        assert_eq!((picker.rows().count(), picker.rows().index), (1, 0));
        picker.query = TextEdit::new("Acme/App");
        assert_eq!((picker.rows().count(), picker.rows().unknown), (1, None));
        picker.query = TextEdit::new("other/tool");
        assert_eq!(picker.rows().unknown.as_deref(), Some("other/tool"));

        picker.find = Some(("other/tool".into(), "other/tool".into(), Lookup::Looking));
        let found = GitHubLookup { repository: repo("other/tool"), connected: false };
        picker.take(News::Found("other/tool".into(), Lookup::Said(Some(found))));
        assert_eq!(picker.rows().repos[0].slug, "other/tool");
        picker.query = TextEdit::new("other");
        assert_eq!(picker.rows().count(), 0);
    }
}
