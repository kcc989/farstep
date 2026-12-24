//! Settings > General > This deployment: shows only when the deployment is older than the app.

use rune::El;

use super::flat::{line, section};
use crate::app::State;
use crate::generated::contract::Role;
use crate::generated::tokens::Palette;
use crate::version::{Known, Older};

pub fn view(s: &State, p: &Palette, known: &Known) -> Option<El> {
    (known.older == Some(Older::Deployment)).then(|| {
        let admin = s.data.me.as_ref().is_some_and(|me| me.role == Role::Admin);
        let sub = if admin {
            "Some things do not work in this app until you update it from where it was deployed."
        } else {
            "Some things do not work in this app until an admin updates it."
        };
        let row = line(p, None, "This deployment is older than the app", sub, []);
        section(p, "This deployment", None, [row])
    })
}
