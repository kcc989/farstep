//! Skills, and Plugins and hooks, on the Plugins page (`Skills.ts`): a project's `.claude` folder
//! (or the general one): skills, plugins, subagents, slash commands, and hooks in settings.json.

use super::parts::Words as _;
use std::path::PathBuf;

use rune::{El, FileDialogOptions, Tx, col, row, text_input};

use super::controls::{Switches, skill_switch, skills_switches};
use super::general::field_box;
use super::parts::{TEXT_BOX, button, elevate, label, list_box, quiet_button};
use crate::app::{SkillsEditor, State, close_skills_editor, edit_settings, skills_job};
use crate::customize::{self, SETTINGS_PATH};
use crate::files;
use crate::generated::contract::{
    ClaudeSettings, Customization, CustomizationKind, DeleteFile, DeleteFilePayload, WriteTextFile,
    WriteTextFilePayload,
};
use crate::generated::tokens::{self, Palette};
use crate::plugins::Part;
use crate::theme::{mono, sans};

fn tile_text(kind: CustomizationKind) -> &'static str {
    match kind {
        CustomizationKind::Skill => "SK",
        CustomizationKind::Agent => "AG",
        CustomizationKind::Command => "/",
    }
}

fn kind_title(kind: CustomizationKind) -> &'static str {
    match kind {
        CustomizationKind::Skill => "Skills",
        CustomizationKind::Agent => "Subagents",
        CustomizationKind::Command => "Slash commands",
    }
}

fn kind_empty(kind: CustomizationKind) -> &'static str {
    match kind {
        CustomizationKind::Skill => {
            "No skills yet. A skill is a folder with a SKILL.md: instructions and files for one kind of task."
        }
        CustomizationKind::Agent => {
            "No subagents. A subagent is a Markdown file in .claude/agents with its own prompt and tools."
        }
        CustomizationKind::Command => {
            "No slash commands. A command is a Markdown prompt in .claude/commands that you run with /name."
        }
    }
}

fn hint(p: &Palette, text: &str) -> El {
    label(text, sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()).wraps()
}

/// `.mono-tile`.
fn tile(p: &Palette, text: &str) -> El {
    row()
        .size(34.0, 34.0)
        .center()
        .radius(tokens::RADIUS_CONTROL)
        .fill(p.sunken.c())
        .border(1.0, p.line.c())
        .child(label(text, mono(tokens::TYPE_MICRO, 14.0, 600.0).tracking(0.44), p.ink.c()))
}

/// `.mcp-row`: tile, name and sub line, status, actions.
fn item_row(p: &Palette, tile_text: &str, title: El, sub: &str, status: Option<&str>, action: El) -> El {
    let mut line = row().w_full().py(14.0).px(16.0).gap(14.0).items_center().child(tile(p, tile_text)).child(
        col()
            .grow(1.0)
            .min_w(0.0)
            .child(title)
            .child(label(sub, sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()).truncate()),
    );
    if let Some(status) = status {
        line = line.child(label(status, sans(13.0, 19.5, 400.0), p.ink2.c()).w(140.0));
    }
    line.child(action)
}

/// `switches`: which skills are on; none for what has no switch.
fn customization_row(s: &State, p: &Palette, item: &Customization, switches: Option<&Switches>) -> El {
    let skill = item.kind == CustomizationKind::Skill;
    let path = customize::delete_path(&item.path, skill);
    let confirming = s.confirm_delete.as_deref() == Some(path.as_str());
    let name = if item.kind == CustomizationKind::Agent { item.name.clone() } else { format!("/{}", item.name) };
    let mut title = row().min_w(0.0).child(label(name, sans(14.0, 21.0, 500.0), p.ink.c()).truncate());
    if let Some(hint) = &item.argument_hint {
        title = title.child(label(format!(" {hint}"), sans(14.0, 21.0, 500.0), p.ink3.c()));
    }
    let status = skill.then_some(if item.model_invocable { "Auto and /name" } else { "Only /name" });
    let delete = row()
        .h(32.0)
        .px(12.0)
        .center()
        .radius(tokens::RADIUS_CONTROL)
        .hover_fill(p.sunken.c())
        .child(label(
            if confirming { "Delete for good" } else { "Delete" },
            sans(13.0, 16.0, 500.0),
            if confirming { p.danger.c() } else { p.ink2.c() },
        ))
        .on_press(move |s: &mut State| {
            if s.confirm_delete.as_deref() != Some(path.as_str()) {
                s.confirm_delete = Some(path.clone());
                return;
            }
            s.confirm_delete = None;
            let path = path.clone();
            skills_job(s, move |client, scope| {
                client
                    .call::<DeleteFile>(&DeleteFilePayload { project_id: scope.to_owned(), path })
                    .map(drop)
                    .map_err(|_| "Could not delete it.".to_owned())
            });
        });
    let action = row()
        .gap(8.0)
        .items_center()
        .child(delete)
        .children(switches.map(|switches| skill_switch(p, switches, &item.name)));
    item_row(p, tile_text(item.kind), title, non_empty(&item.description), status, action).key(item.path.clone())
}

fn non_empty(text: &str) -> &str {
    if text.is_empty() { "No description" } else { text }
}

/// `.setting`: a section title with an optional action, then its list or empty line.
fn section(p: &Palette, title: &str, action: Option<El>, body: Vec<El>) -> El {
    let mut head =
        row().w_full().items_center().justify_between().child(label(title, sans(14.0, 21.0, 600.0), p.ink.c()));
    if let Some(action) = action {
        head = head.child(action);
    }
    col().w_full().pt(8.0).gap(12.0).child(head).children(body)
}

fn kind_section(
    s: &State,
    p: &Palette,
    kind: CustomizationKind,
    items: &[Customization],
    switches: Option<&Switches>,
    action: Option<El>,
) -> El {
    let ours: Vec<&Customization> = items.iter().filter(|item| item.kind == kind).collect();
    let body = if ours.is_empty() {
        hint(p, kind_empty(kind)).mt(3.0)
    } else {
        list_box(p, ours.into_iter().map(|item| customization_row(s, p, item, switches)))
    };
    section(p, kind_title(kind), action, vec![body])
}

fn field(p: &Palette, title: &str, input: El) -> El {
    col()
        .grow(1.0)
        .flex_basis(0.0)
        .min_w(0.0)
        .gap(6.0)
        .child(label(title, sans(14.0, 21.0, 600.0), p.ink.c()))
        .child(input)
}

fn line_input(
    p: &Palette,
    edit: &rune::TextEdit,
    key: &'static str,
    name: &'static str,
    placeholder: &'static str,
    code: bool,
    on_edit: fn(&mut State) -> &mut rune::TextEdit,
) -> El {
    let style = if code { mono(14.0, 21.0, 400.0) } else { sans(14.0, 21.0, 400.0) };
    field_box(p, 38.0).role(TEXT_BOX).items_center().child(
        text_input(edit, style)
            .key(key)
            .label(name)
            .placeholder(placeholder, p.ink3.c())
            .color(p.ink.c())
            .on_edit(on_edit)
            .grow(1.0),
    )
}

/// `.ctx-textarea`: white, a hairline, 8px radius.
fn area(p: &Palette, edit: &rune::TextEdit, key: &'static str, name: &'static str, height: f32, code: bool) -> El {
    let style = if code { mono(tokens::TYPE_CODE, 20.0, 400.0) } else { sans(14.0, 21.0, 400.0) };
    let field: fn(&mut State) -> &mut rune::TextEdit = match key {
        "settings-text" => |s| &mut s.settings_text,
        _ => |s| &mut s.skill_body,
    };
    row()
        .role(TEXT_BOX)
        .w_full()
        .min_h(height)
        .py(10.0)
        .px(12.0)
        .radius(tokens::RADIUS_CONTROL)
        .fill(p.raised.c())
        .border(1.0, p.line.c())
        .child(text_input(edit, style).key(key).label(name).color(p.ink.c()).on_edit(field).grow(1.0))
}

/// `.button-row.end`: the notice, then the buttons.
fn form_buttons(p: &Palette, notice: Option<&str>, buttons: Vec<El>) -> El {
    let mut line = row().w_full().justify_end().items_center().gap(8.0).pt(4.0);
    if let Some(notice) = notice {
        line = line.child(label(notice, sans(13.0, 19.5, 400.0), p.danger.c()).grow(1.0).wraps());
    }
    line.children(buttons)
}

fn cancel(p: &Palette) -> El {
    quiet_button(p, "Cancel").on_press(|s: &mut State| {
        crate::forms::discard_editor(s);
        close_skills_editor(s);
    })
}

/// `.mcp-form`: the raised box a form sits in.
fn form(p: &Palette, children: Vec<El>) -> El {
    elevate(col().w_full().py(18.0).px(20.0).gap(14.0).radius(tokens::RADIUS_CARD).fill(p.raised.c()), p.group)
        .children(children)
}

fn skill_form(s: &State, p: &Palette) -> El {
    let pair = row()
        .w_full()
        .gap(16.0)
        .child(field(
            p,
            "Name",
            line_input(p, &s.skill_name, "skill-name", "Name", "review-pr", true, |s| &mut s.skill_name),
        ))
        .child(field(
            p,
            "When to use it",
            line_input(
                p,
                &s.skill_description,
                "skill-description",
                "When to use it",
                "Review a pull request for bugs and style.",
                false,
                |s| &mut s.skill_description,
            ),
        ));
    let body = col()
        .w_full()
        .gap(6.0)
        .child(label("Instructions", sans(14.0, 21.0, 600.0), p.ink.c()))
        .child(area(p, &s.skill_body, "skill-body", "Instructions", 174.0, false))
        .child(hint(p, "Or upload a skill's files (SKILL.md and the files it uses) into a folder with this name."));
    let buttons = form_buttons(
        p,
        s.skills_notice.as_deref(),
        vec![
            button(p, "Upload files", false, 36.0).key("skill-upload").on_press(pick_skill_files),
            cancel(p),
            button(p, "Save skill", true, 36.0).key("skill-save").on_press(save_skill),
        ],
    );
    form(p, vec![pair, body, buttons])
}

fn plugin_form(s: &State, p: &Palette) -> El {
    let pair = row()
        .w_full()
        .gap(16.0)
        .child(field(
            p,
            "Plugin",
            line_input(p, &s.plugin_id, "plugin-id", "Plugin", "name@marketplace", true, |s| &mut s.plugin_id),
        ))
        .child(field(
            p,
            "Marketplace source",
            line_input(
                p,
                &s.plugin_source,
                "plugin-source",
                "Marketplace source",
                "owner/repo or a git URL",
                true,
                |s| &mut s.plugin_source,
            ),
        ));
    let note = hint(
        p,
        "Claude threads install it before their first turn. Leave the source empty for a marketplace that is \
         already listed.",
    );
    let buttons = form_buttons(
        p,
        s.skills_notice.as_deref(),
        vec![cancel(p), button(p, "Add plugin", true, 36.0).key("plugin-save").on_press(save_plugin)],
    );
    form(p, vec![pair, note, buttons])
}

fn settings_form(s: &State, p: &Palette) -> El {
    let body = col()
        .w_full()
        .gap(6.0)
        .child(label(SETTINGS_PATH, sans(14.0, 21.0, 600.0), p.ink.c()))
        .child(area(p, &s.settings_text, "settings-text", "settings.json", 300.0, true))
        .child(hint(
            p,
            "Claude Code settings for every thread: hooks, permissions, env, enabledPlugins and \
             extraKnownMarketplaces.",
        ));
    let buttons = form_buttons(
        p,
        s.skills_notice.as_deref(),
        vec![cancel(p), button(p, "Save settings", true, 36.0).key("settings-save").on_press(save_settings)],
    );
    form(p, vec![body, buttons])
}

fn plugins(s: &State, p: &Palette, settings: &ClaudeSettings) -> El {
    let editing = s.skills_editor == SkillsEditor::Plugin;
    let action = (!editing).then(|| {
        button(p, "Add plugin", false, 36.0).key("add-plugin").on_press(|s: &mut State| {
            close_skills_editor(s);
            s.skills_editor = SkillsEditor::Plugin;
            crate::forms::fill_skills(s);
        })
    });
    let mut body = Vec::new();
    if editing {
        body.push(plugin_form(s, p));
    }
    body.push(if settings.plugins.is_empty() {
        hint(
            p,
            "No plugins. A plugin bundles skills, agents, hooks and MCP servers, installed from a marketplace \
             repository.",
        )
        .mt(3.0)
    } else {
        list_box(
            p,
            settings.plugins.iter().map(|id| {
                let title = label(id, mono(14.0, 21.0, 500.0), p.ink.c()).truncate();
                let plugin = id.clone();
                let remove = quiet_button(p, "Remove").on_press(move |s: &mut State| {
                    let plugin = plugin.clone();
                    skills_job(s, move |client, scope| {
                        change_settings(client, scope, |text| customize::with_plugin(text, &plugin, "", true))
                    });
                });
                item_row(p, "PL", title, "Claude threads only", None, remove).key(id.clone())
            }),
        )
    });
    if !settings.marketplaces.is_empty() {
        body.push(hint(p, &format!("Marketplaces: {}", settings.marketplaces.join(", "))));
    }
    section(p, "Plugins", action, body)
}

fn hooks(s: &State, p: &Palette, settings: &ClaudeSettings) -> El {
    let editing = s.skills_editor == SkillsEditor::Settings;
    let action =
        (!editing).then(|| button(p, "Edit settings.json", false, 36.0).key("edit-settings").on_press(edit_settings));
    let mut body = Vec::new();
    if editing {
        body.push(settings_form(s, p));
    }
    let (text, color) = match &settings.error {
        Some(error) => (error.clone(), p.danger.c()),
        None if settings.hooks.is_empty() => {
            ("No hooks. Hooks run shell commands on events such as PreToolUse or Stop.".to_owned(), p.ink3.c())
        }
        None => (format!("Hooks on {}. Claude threads run them.", settings.hooks.join(", ")), p.ink3.c()),
    };
    body.push(label(text, sans(tokens::TYPE_META, 18.75, 400.0), color).wraps().mt(3.0));
    section(p, "Hooks and settings", action, body)
}

/// The skills with what agents load them for, or the plugins and hooks. `general`: of all projects.
pub fn view(s: &State, p: &Palette, general: bool, part: Part) -> Vec<El> {
    let about = if general {
        "For every project and chat. A project's own skill with the same name wins."
    } else {
        "Only for this project. They live in its .claude folder, and agents can change them too: see Changes by agents."
    };
    let mut children = vec![hint(p, about)];
    let Some(custom) = &s.data.customization else {
        children.push(if s.data.loaded {
            super::failed::load(p, "The skills and plugins did not load")
        } else {
            hint(p, "Loading")
        });
        return children;
    };
    if s.skills_editor == SkillsEditor::None
        && let Some(notice) = &s.skills_notice
    {
        children.push(label(notice, sans(13.0, 19.5, 400.0), p.danger.c()).wraps());
    }
    let (items, settings) = (custom.items.as_slice(), &custom.settings);
    if part != Part::Skills {
        children.extend([plugins(s, p, settings), hooks(s, p, settings)]);
        return children;
    }
    let (switches, line) = skills_switches(s, p, general);
    children.extend(line);
    let new_skill = (s.skills_editor != SkillsEditor::Skill).then(|| {
        let upload = button(p, if s.skills_uploading { "Uploading…" } else { "Upload .zip" }, false, 36.0)
            .key("upload-skill-zip");
        row().gap(8.0).child(if s.skills_uploading { upload } else { upload.on_press(pick_skill_zip) }).child(
            button(p, "New skill", true, 36.0).key("new-skill").on_press(|s: &mut State| {
                close_skills_editor(s);
                s.skills_editor = SkillsEditor::Skill;
                crate::forms::fill_skills(s);
            }),
        )
    });
    if s.skills_editor == SkillsEditor::Skill {
        children.push(skill_form(s, p));
    }
    children.push(kind_section(s, p, CustomizationKind::Skill, items, switches.as_ref(), new_skill));
    children.push(kind_section(s, p, CustomizationKind::Agent, items, None, None));
    children.push(kind_section(s, p, CustomizationKind::Command, items, None, None));
    children
}

fn save_skill(s: &mut State) {
    let (name, description, body) =
        (s.skill_name.text.trim().to_owned(), s.skill_description.text.clone(), s.skill_body.text.clone());
    if !customize::valid_skill_name(&name) {
        s.skills_notice = Some("Use a short lowercase name with hyphens.".into());
        return;
    }
    if description.trim().is_empty() || body.trim().is_empty() {
        s.skills_notice = Some("Say when to use it and write the instructions.".into());
        return;
    }
    crate::forms::sends(s);
    skills_job(s, move |client, scope| {
        let payload = WriteTextFilePayload {
            project_id: scope.to_owned(),
            path: format!(".claude/skills/{name}/SKILL.md"),
            content: customize::skill_file(&name, &description, &body),
        };
        client.call::<WriteTextFile>(&payload).map(drop).map_err(|_| "The skill was not saved.".to_owned())
    });
}

fn pick_skill_files(s: &mut State, tx: &mut Tx) {
    if !customize::valid_skill_name(s.skill_name.text.trim()) {
        s.skills_notice = Some("Name the skill first: its files go in a folder with that name.".into());
        return;
    }
    let options = FileDialogOptions { title: "Upload skill files".into(), ..Default::default() };
    tx.open_files(options, |s: &mut State, picked, _tx| {
        let Ok(Some(paths)) = picked else { return };
        upload_skill_files(s, paths);
    });
}

fn upload_skill_files(s: &mut State, paths: Vec<PathBuf>) {
    if paths.is_empty() {
        return;
    }
    let folder = format!(".claude/skills/{}", s.skill_name.text.trim());
    crate::forms::sends(s);
    skills_job(s, move |_client, scope| {
        for path in &paths {
            let name = path.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default();
            let bytes = std::fs::read(path).map_err(|_| format!("{name} could not be read."))?;
            if !files::put(scope, &format!("{folder}/{name}"), &bytes, &files::content_type(path)) {
                return Err(format!("{name} was not uploaded."));
            }
        }
        Ok(())
    });
}

fn save_plugin(s: &mut State) {
    let (id, source) = (s.plugin_id.text.trim().to_owned(), s.plugin_source.text.trim().to_owned());
    if !customize::valid_plugin_id(&id) {
        s.skills_notice = Some("Write the plugin as name@marketplace.".into());
        return;
    }
    crate::forms::sends(s);
    skills_job(s, move |client, scope| {
        change_settings(client, scope, |text| customize::with_plugin(text, &id, &source, false))
    });
}

fn save_settings(s: &mut State) {
    let text = s.settings_text.text.clone();
    crate::forms::sends(s);
    skills_job(s, move |client, scope| change_settings(client, scope, |_| customize::checked_settings(&text)));
}

/// Reads settings.json, changes it with `edit`, and writes it back.
fn change_settings(
    client: &crate::rpc::Client,
    scope: &str,
    edit: impl FnOnce(&str) -> Result<String, String>,
) -> Result<(), String> {
    let current = customize::read_settings(scope)?;
    let content = edit(&current)?;
    let payload = WriteTextFilePayload { project_id: scope.to_owned(), path: SETTINGS_PATH.to_owned(), content };
    client.call::<WriteTextFile>(&payload).map(drop).map_err(|_| "settings.json was not saved.".to_owned())
}

/// Upload .zip: a skill archive, as Claude exports skills, unpacked into `.claude/skills`.
fn pick_skill_zip(_: &mut State, tx: &mut rune::Tx) {
    let options = rune::FileDialogOptions {
        title: "Upload a skill".into(),
        filters: vec![("Zip archive".into(), vec!["zip".into()])],
        ..Default::default()
    };
    tx.open_file(options, |s: &mut State, result, _| {
        let Ok(Some(path)) = result else { return };
        s.skills_uploading = true;
        skills_job(s, move |_, scope| customize::upload_skill_zip(scope, &path).map(drop));
    });
}
