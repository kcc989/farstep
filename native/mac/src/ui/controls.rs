//! Agent controls (`Controls.ts`): the editor for one layer of controls, on Settings, on a
//! project's settings, and in the composer's Tools pop-over. Each change saves at once; a
//! value set in a lower layer says where it came from, and Default hands it back.

use std::collections::BTreeMap;

use rune::{Align, El, PopupItem, PopupMenu, ScrollSpec, Side, Tx, col, el, row};

use super::parts::{elevate, icon, label, page_head, settings_page, window_head, window_page};
use crate::app::{Route, State, controls_target, effort_label, resolve_controls, save_controls};
use crate::beside::on_side;
use crate::generated::color::{Rgba, Shadow};
use crate::generated::contract::{
    Controls, ControlsPatch, ControlsScope, ControlsView, CustomizationKind, Effort, McpConnectionStatus,
    PermissionMode, ToolRule,
};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::theme::{mono, sans};

/// `.switch-knob`'s `0 1px 2px rgb(0 0 0 / 0.2)`.
const KNOB: &[Shadow] =
    &[Shadow { x: 0.0, y: 1.0, blur: 2.0, spread: 0.0, color: Rgba::hex(0x000000, 0.2), inset: false }];

const MODES: [(PermissionMode, &str); 4] = [
    (PermissionMode::Auto, "Auto"),
    (PermissionMode::AcceptEdits, "Accept edits"),
    (PermissionMode::Ask, "Ask"),
    (PermissionMode::Plan, "Plan"),
];

pub const EFFORTS: [Effort; 6] = [Effort::Off, Effort::Low, Effort::Medium, Effort::High, Effort::Xhigh, Effort::Max];

/// `TOOL_KEYS`.
const TOOL_KEYS: [(&str, &str); 10] = [
    ("bash", "Run shell commands"),
    ("edit", "Edit and write files"),
    ("read", "Read files"),
    ("web_search", "Search the web"),
    ("web_fetch", "Fetch web pages"),
    ("code_mode", "Run small programs that call the connected tools"),
    ("github", "Read GitHub (issues, pull requests, code)"),
    ("github_write", "Change GitHub (push, pull requests, comments, reviews)"),
    ("linear", "Read Linear (issues, projects, comments)"),
    ("linear_write", "Change Linear (create and update issues, comment)"),
];

const EFFORT_HINT: &str = "How long the model thinks before it answers. More effort is slower and uses more tokens.";

fn mode_hint(mode: PermissionMode) -> &'static str {
    match mode {
        PermissionMode::Auto => "Agents use every tool that is on, without asking.",
        PermissionMode::AcceptEdits => "File edits run at once. Commands and other tools ask you first.",
        PermissionMode::Ask => "Agents ask you before any tool that changes something.",
        PermissionMode::Plan => "Read-only. Agents read and plan, and change nothing.",
    }
}

fn rule_label(rule: ToolRule) -> &'static str {
    match rule {
        ToolRule::Allow => "Allow",
        ToolRule::Ask => "Ask",
        ToolRule::Deny => "Off",
    }
}

fn rule_id(rule: ToolRule) -> &'static str {
    match rule {
        ToolRule::Allow => "allow",
        ToolRule::Ask => "ask",
        ToolRule::Deny => "deny",
    }
}

pub fn effort_id(effort: Effort) -> &'static str {
    match effort {
        Effort::Off => "off",
        Effort::Low => "low",
        Effort::Medium => "medium",
        Effort::High => "high",
        Effort::Xhigh => "xhigh",
        Effort::Max => "max",
    }
}

fn scope_label(scope: ControlsScope) -> &'static str {
    match scope {
        ControlsScope::General => "Settings",
        ControlsScope::Project => "project",
        ControlsScope::Chat => "this chat",
    }
}

fn scope_hint(scope: ControlsScope) -> &'static str {
    match scope {
        ControlsScope::General => "Defaults for every project and chat. Projects and chats can change them.",
        ControlsScope::Project => "Defaults for this project's threads. Each chat can change them.",
        ControlsScope::Chat => "Only this chat. Changes apply from the next message.",
    }
}

/// Which layer set a value: the one nearest the chat that has it.
fn source_of(view: &ControlsView, has: impl Fn(&Controls) -> bool) -> Option<ControlsScope> {
    if view.chat.as_ref().is_some_and(&has) {
        Some(ControlsScope::Chat)
    } else if view.project.as_ref().is_some_and(&has) {
        Some(ControlsScope::Project)
    } else {
        has(&view.general).then_some(ControlsScope::General)
    }
}

fn layer_of(view: &ControlsView, scope: ControlsScope) -> Option<&Controls> {
    match scope {
        ControlsScope::General => Some(&view.general),
        ControlsScope::Project => view.project.as_ref(),
        ControlsScope::Chat => view.chat.as_ref(),
    }
}

fn empty_patch() -> ControlsPatch {
    ControlsPatch { mode: None, effort: None, web_search: None, skills: None, skill: None, servers: None, rules: None }
}

fn one(key: &str, value: Option<bool>) -> Option<BTreeMap<String, Option<bool>>> {
    Some(BTreeMap::from([(key.to_owned(), value)]))
}

/// `.controls-from`: "from Settings" when a lower layer set the value.
fn from_note(p: &Palette, scope: ControlsScope, source: Option<ControlsScope>) -> Option<El> {
    let source = source.filter(|source| *source != scope)?;
    Some(label(format!("from {}", scope_label(source)), sans(12.0, 18.0, 400.0), p.ink3.c()))
}

/// `.controls-section-title`: small, uppercase.
fn section_head(p: &Palette, title: &str, note: Option<El>) -> El {
    row()
        .gap(8.0)
        .items_center()
        .child(label(title.to_uppercase(), sans(12.0, 18.0, 600.0).tracking(0.24), p.ink3.c()))
        .children(note)
}

/// `.controls-row-hint` as a `p`: 12px above and below.
fn hint_line(p: &Palette, text: &str) -> El {
    label(text, sans(12.0, 18.0, 400.0), p.ink3.c()).wrap().my(12.0)
}

/// `.switch`: ink when on, the track when off.
pub fn switch(p: &Palette, on: bool) -> El {
    let knob =
        elevate(el().size(16.0, 16.0).radius(999.0).fill(p.sheet.c()), KNOB).absolute(if on { 17.0 } else { 3.0 }, 3.0);
    el().size(36.0, 22.0).radius(999.0).fill(if on { p.ink.c() } else { p.track.c() }).child(knob)
}

/// `.controls-row`: a raised line with a hairline inside.
fn control_row(p: &Palette, compact: bool) -> El {
    let (min_h, py, px) = if compact { (32.0, 4.0, 10.0) } else { (36.0, 6.0, 12.0) };
    row()
        .w_full()
        .min_h(min_h)
        .py(py)
        .px(px)
        .gap(10.0)
        .items_center()
        .radius(tokens::RADIUS_CONTROL)
        .fill(p.raised.c())
        .border(1.0, p.line.c())
}

fn row_text(p: &Palette, text: &str, hint: Option<&str>, tool: bool) -> El {
    let style = if tool { mono(12.5, 18.75, 500.0) } else { sans(14.0, 21.0, 500.0) };
    col()
        .grow(1.0)
        .flex_basis(0.0)
        .min_w(0.0)
        .gap(2.0)
        .child(label(text, style, p.ink.c()).truncate())
        .children(hint.map(|hint| label(hint, sans(12.0, 18.0, 400.0), p.ink3.c())))
}

/// A `select` at 13px: the sunken box with the up-down chevron.
fn select(p: &Palette, text: &str, width: Option<f32>) -> El {
    let base = row().h(38.0).px(8.0).gap(6.0).items_center().radius(10.0).fill(p.sunken.c()).border(1.0, p.line.c());
    let base = match width {
        Some(width) => base.min_w(width),
        None => base.w_full(),
    };
    base.child(label(text, sans(13.0, 16.0, 500.0), p.ink.c()).grow(1.0).truncate()).child(icon(
        &icons::UPDOWN,
        14.0,
        p.ink3.c(),
    ))
}

/// The rule menu of one tool: Default, Allow, Ask or Off.
fn rule_select(p: &Palette, key: &str, own: Option<ToolRule>) -> El {
    let anchor = format!("rule-{key}");
    let key = key.to_owned();
    select(p, own.map_or("Default", rule_label), Some(96.0)).key(anchor.clone()).on_press(
        move |s: &mut State, tx: &mut Tx| {
            let key = key.clone();
            let mut items = vec![("default".to_owned(), "Default".to_owned())];
            items.extend(
                [ToolRule::Allow, ToolRule::Ask, ToolRule::Deny]
                    .into_iter()
                    .map(|rule| (rule_id(rule).to_owned(), rule_label(rule).to_owned())),
            );
            let selected = own.map_or("default", rule_id);
            tx.popup_menu(PopupMenu::picker(items, selected), anchor.as_str(), move |s: &mut State, picked, _| {
                let Some(picked) = picked else { return };
                let rule = [ToolRule::Allow, ToolRule::Ask, ToolRule::Deny].into_iter().find(|r| rule_id(*r) == picked);
                let mut patch = empty_patch();
                patch.rules = Some(BTreeMap::from([(key, rule)]));
                save_controls(s, patch);
            });
            let _ = s;
        },
    )
}

fn pick_effort(s: &mut State, tx: &mut Tx) {
    let Some(view) = s.data.controls.as_ref() else { return };
    let Some((scope, ..)) = controls_target(s) else { return };
    let own = layer_of(view, scope).and_then(|layer| layer.effort);
    let mut items = vec![("default".to_owned(), default_effort_text(view, scope))];
    items.extend(EFFORTS.iter().map(|effort| (effort_id(*effort).to_owned(), effort_label(*effort).to_owned())));
    let selected = own.map_or("default", effort_id);
    tx.popup_menu(PopupMenu::picker(items, selected), "controls-effort", |s: &mut State, picked, _| {
        let Some(picked) = picked else { return };
        let mut patch = empty_patch();
        patch.effort = Some(EFFORTS.into_iter().find(|effort| effort_id(*effort) == picked));
        save_controls(s, patch);
    });
}

/// The effort this chat's turns run with; nothing for the model's default.
pub fn chat_effort(s: &State) -> Option<Effort> {
    resolve_controls(s.data.controls.as_ref()?).effort
}

/// What an effort's row in the model menu is called, apart from the ids of models.
fn effort_row(effort: Option<Effort>) -> String {
    format!("effort:{}", effort.map_or("default", effort_id))
}

fn effort_rows() -> impl Iterator<Item = Option<Effort>> {
    std::iter::once(None).chain(EFFORTS.into_iter().map(Some))
}

/// The efforts, for the model menu below the message box (`effortRow` in `ModelMenu.ts`).
pub fn effort_menu(s: &State) -> Option<PopupMenu> {
    s.data.controls.as_ref()?;
    let current = chat_effort(s);
    let rows = effort_rows().map(|effort| {
        let name = effort.map_or("Default", effort_label);
        PopupItem::new(effort_row(effort), name).checked(effort == current)
    });
    Some(PopupMenu::new().items(rows))
}

/// Saves the picked effort for this chat; false when the row is not an effort.
pub fn pick_chat_effort(s: &mut State, picked: &str) -> bool {
    let Some(effort) = effort_rows().find(|effort| effort_row(*effort) == picked) else { return false };
    let mut patch = empty_patch();
    patch.effort = Some(effort);
    save_controls(s, patch);
    true
}

/// The permission mode below the message box, each with what it does.
pub fn pick_chat_mode(s: &mut State, tx: &mut Tx) {
    let Some(view) = s.data.controls.as_ref() else { return };
    let current = resolve_controls(view).mode;
    let menu = MODES.iter().fold(PopupMenu::new(), |menu, (mode, name)| {
        menu.item(PopupItem::new(*name, *name).checked(*mode == current))
            .item(PopupItem::new(format!("{name}-hint"), mode_hint(*mode)).enabled(false))
    });
    let right = s.right;
    tx.popup_menu(menu, s.at("foot-mode"), move |s: &mut State, picked, _| {
        let Some((mode, _)) = MODES.iter().find(|(_, name)| Some(*name) == picked) else { return };
        let mut patch = empty_patch();
        patch.mode = Some(Some(*mode));
        on_side(s, right, |s| save_controls(s, patch));
    });
}

fn default_effort_text(view: &ControlsView, scope: ControlsScope) -> String {
    let own = layer_of(view, scope).and_then(|layer| layer.effort);
    match resolve_controls(view).effort {
        Some(effort) if scope != ControlsScope::General && own.is_none() => {
            format!("Default ({})", effort_label(effort))
        }
        _ => "Model default".into(),
    }
}

/// `.segmented` for the permission mode; in the pop-over its segments share the width.
fn modes(p: &Palette, selected: PermissionMode, stretch: bool) -> El {
    let segments = MODES.iter().map(|&(mode, text)| {
        let on = mode == selected;
        let base = row().h(30.0).px(if stretch { 6.0 } else { 12.0 }).center().radius(8.0);
        let base = if stretch { base.grow(1.0).flex_basis(0.0) } else { base };
        let base = if on { elevate(base.fill(p.raised.c()), p.control) } else { base };
        base.child(label(text, sans(13.0, 16.0, 500.0), if on { p.ink.c() } else { p.ink2.c() }))
            .key(format!("mode-{text}"))
            .on_press(move |s: &mut State| {
                let mut patch = empty_patch();
                patch.mode = Some(Some(mode));
                save_controls(s, patch);
            })
    });
    let group = row().padding(3.0).gap(2.0).radius(10.0).fill(p.sunken.c()).border(1.0, p.line.c());
    if stretch { group.w_full() } else { group.self_start() }.children(segments)
}

/// Every control for the layer on show: `ControlsEditor`.
pub fn editor(s: &State, p: &Palette, compact: bool) -> El {
    let (Some(view), Some((scope, ..))) = (s.data.controls.as_ref(), controls_target(s)) else {
        return label("Loading controls", sans(14.0, 21.0, 400.0), p.ink3.c());
    };
    let empty =
        Controls { mode: None, effort: None, web_search: None, skills: None, skill: None, servers: None, rules: None };
    let own = layer_of(view, scope).unwrap_or(&empty);
    let effective = resolve_controls(view);
    let general = scope == ControlsScope::General;

    // Permissions.
    let mut hint =
        row().w_full().child(label(mode_hint(effective.mode), sans(12.0, 18.0, 400.0), p.ink3.c()).wrap().shrink());
    if own.mode.is_some() && !general {
        hint =
            hint.child(label(" Use the default", sans(12.0, 18.0, 400.0), p.signal.c()).on_press(|s: &mut State| {
                let mut patch = empty_patch();
                patch.mode = Some(None);
                save_controls(s, patch);
            }));
    }
    let permissions = col()
        .w_full()
        .gap(8.0)
        .child(section_head(p, "Permissions", from_note(p, scope, source_of(view, |l| l.mode.is_some()))))
        .child(modes(p, effective.mode, compact))
        .child(hint.my(12.0));

    // Effort.
    let effort_text = match own.effort {
        Some(effort) => effort_label(effort).to_owned(),
        None => default_effort_text(view, scope),
    };
    let effort = col()
        .w_full()
        .gap(8.0)
        .child(section_head(p, "Effort", from_note(p, scope, source_of(view, |l| l.effort.is_some()))))
        .child(select(p, &effort_text, None).key("controls-effort").on_press(pick_effort))
        .children((!compact).then(|| hint_line(p, EFFORT_HINT)));

    // Capabilities.
    let web = control_row(p, compact)
        .child(row_text(p, "Web search", (!compact).then_some("Search the web and read pages."), false))
        .children(from_note(p, scope, source_of(view, |l| l.web_search.is_some())))
        .child(switch(p, effective.web_search).key("controls-web").on_press(move |s: &mut State| {
            let mut patch = empty_patch();
            patch.web_search = Some(Some(!effective_web(s)));
            save_controls(s, patch);
        }));
    let skills_on = effective.skills;
    let skills = control_row(p, compact)
        .child(row_text(p, "Skills", (!compact).then_some("Agents load the project's skills when a task fits."), false))
        .children(from_note(p, scope, source_of(view, |l| l.skills.is_some())))
        .child(switch(p, skills_on).key("controls-skills").on_press(move |s: &mut State| {
            let mut patch = empty_patch();
            patch.skills = Some(Some(!skills_on));
            save_controls(s, patch);
        }));
    let capabilities = col().w_full().gap(8.0).child(section_head(p, "Capabilities", None)).child(web).child(skills);

    let mut sections = vec![permissions];
    // A project sets effort beside each model, in General.
    if scope != ControlsScope::Project {
        sections.push(effort);
    }
    sections.push(capabilities);

    // One switch per project skill, under Skills.
    let skill_names = project_skills(s, scope);
    if !skill_names.is_empty() && skills_on {
        let rows = skill_names.into_iter().map(|name| {
            let on = effective.skill.get(&name).copied().unwrap_or(true);
            let note =
                from_note(p, scope, source_of(view, |l| l.skill.as_ref().is_some_and(|m| m.contains_key(&name))));
            let key = name.clone();
            control_row(p, compact).child(row_text(p, &name, None, true)).children(note).child(
                switch(p, on).key(format!("skill-{name}")).on_press(move |s: &mut State| {
                    let mut patch = empty_patch();
                    patch.skill = one(&key, Some(!on));
                    save_controls(s, patch);
                }),
            )
        });
        sections.push(col().ml(18.0).mt(6.0).gap(6.0).children(rows));
    }

    // Connectors.
    let servers: Vec<_> = if general {
        Vec::new()
    } else {
        s.data
            .project
            .as_ref()
            .map(|project| project.mcp.iter().filter(|c| c.status != McpConnectionStatus::Pending).collect())
            .unwrap_or_default()
    };
    if !servers.is_empty() {
        let mut section = col().w_full().gap(8.0).child(section_head(p, "Connectors", None));
        for server in servers {
            let name = server.name.clone();
            let on = effective.servers.get(&name).copied().unwrap_or(true);
            let tools: Vec<String> = server.tools.clone().flatten().unwrap_or_default();
            let expanded = s.controls_expanded.as_deref() == Some(name.as_str());
            let count = if server.status == McpConnectionStatus::Expired {
                "needs sign-in".to_owned()
            } else {
                format!("{} tool{}", tools.len(), if tools.len() == 1 { "" } else { "s" })
            };
            let tile =
                row().size(40.0, 40.0).center().radius(10.0).fill(p.sunken.c()).border(1.0, p.line.c()).child(label(
                    monogram(&name),
                    mono(12.0, 14.0, 600.0),
                    p.ink.c(),
                ));
            let mut expand = row()
                .grow(1.0)
                .flex_basis(0.0)
                .min_w(0.0)
                .gap(8.0)
                .items_center()
                .child(tile)
                .child(label(&name, sans(14.0, 21.0, 500.0), if on { p.ink.c() } else { p.ink3.c() }).truncate())
                .child(label(count, sans(12.0, 18.0, 400.0), p.ink3.c()));
            if !tools.is_empty() {
                let toggled = name.clone();
                expand = expand.child(icon(&icons::CHEVRON_DOWN, 14.0, p.ink2.c())).on_press(move |s: &mut State| {
                    s.controls_expanded = if s.controls_expanded.as_deref() == Some(toggled.as_str()) {
                        None
                    } else {
                        Some(toggled.clone())
                    };
                });
            }
            let note =
                from_note(p, scope, source_of(view, |l| l.servers.as_ref().is_some_and(|m| m.contains_key(&name))));
            let key = name.clone();
            let line = control_row(p, compact).child(expand).children(note).child(
                switch(p, on).key(format!("server-{name}")).on_press(move |s: &mut State| {
                    let mut patch = empty_patch();
                    patch.servers = one(&key, Some(!on));
                    save_controls(s, patch);
                }),
            );
            let mut block = col().w_full().child(line);
            if expanded && on {
                let rows = tools.iter().map(|tool| {
                    let key = mcp_tool_key(&name, tool);
                    let note = from_note(
                        p,
                        scope,
                        source_of(view, |l| l.rules.as_ref().is_some_and(|m| m.contains_key(&key))),
                    );
                    let own_rule = own.rules.as_ref().and_then(|rules| rules.get(&key)).copied();
                    control_row(p, compact)
                        .child(row_text(p, tool, None, true))
                        .children(note)
                        .child(rule_select(p, &key, own_rule))
                });
                block = block.child(col().ml(18.0).mt(6.0).gap(6.0).children(rows));
            }
            section = section.child(block);
        }
        sections.push(section);
    }

    // Built-in tools.
    let tools = TOOL_KEYS.iter().map(|&(key, text)| {
        let note = from_note(p, scope, source_of(view, |l| l.rules.as_ref().is_some_and(|m| m.contains_key(key))));
        let own_rule = own.rules.as_ref().and_then(|rules| rules.get(key)).copied();
        control_row(p, compact)
            .child(row_text(p, text, None, false))
            .children(note)
            .child(rule_select(p, key, own_rule))
    });
    sections.push(col().w_full().gap(8.0).child(section_head(p, "Built-in tools", None)).children(tools));

    // Foot: which layer this is, or why the last change failed, and Reset.
    let notice = match &s.controls_error {
        Some(error) => label(error, sans(12.0, 18.0, 400.0), p.danger.c()),
        None => label(scope_hint(scope), sans(12.0, 18.0, 400.0), p.ink3.c()),
    };
    let mut foot = row().w_full().gap(12.0).items_center().child(notice.shrink().wrap()).child(el().grow(1.0));
    if !general && !layer_empty(own, scope) {
        let (servers, rules, skill) = (keys(&own.servers), keys(&own.rules), keys(&own.skill));
        foot = foot.child(
            label("Reset to defaults", sans(14.0, 21.0, 400.0), p.signal.c()).key("controls-reset").on_press(
                move |s: &mut State| {
                    let patch = ControlsPatch {
                        mode: Some(None),
                        effort: (scope != ControlsScope::Project).then_some(None),
                        web_search: Some(None),
                        skills: Some(None),
                        skill: Some(skill.iter().map(|k| (k.clone(), None)).collect()),
                        servers: Some(servers.iter().map(|k| (k.clone(), None)).collect()),
                        rules: Some(rules.iter().map(|k| (k.clone(), None)).collect()),
                    };
                    save_controls(s, patch);
                },
            ),
        );
    }
    sections.push(foot);

    col().w_full().max_w(680.0).gap(if compact { 14.0 } else { 18.0 }).children(sections)
}

fn effective_web(s: &State) -> bool {
    s.data.controls.as_ref().is_none_or(|view| resolve_controls(view).web_search)
}

fn keys<V>(map: &Option<BTreeMap<String, V>>) -> Vec<String> {
    map.as_ref().map(|map| map.keys().cloned().collect()).unwrap_or_default()
}

/// A project's effort is not set here, so it does not count.
fn layer_empty(layer: &Controls, scope: ControlsScope) -> bool {
    layer.mode.is_none()
        && (layer.effort.is_none() || scope == ControlsScope::Project)
        && layer.web_search.is_none()
        && layer.skills.is_none()
        && layer.skill.is_none()
        && layer.servers.is_none()
        && layer.rules.is_none()
}

/// The project's skill names, from its `.claude/` folder; none on Settings.
fn project_skills(s: &State, scope: ControlsScope) -> Vec<String> {
    if scope == ControlsScope::General {
        return Vec::new();
    }
    s.data
        .customization
        .as_ref()
        .map(|c| {
            c.items.iter().filter(|item| item.kind == CustomizationKind::Skill).map(|item| item.name.clone()).collect()
        })
        .unwrap_or_default()
}

/// "LI" for linear: the first two letters, upper case (`name.slice(0, 2)`).
fn monogram(name: &str) -> String {
    name.chars().take(2).collect::<String>().to_uppercase()
}

/// `mcpToolKey`: the tool key of one MCP tool, the form Claude Code uses.
fn mcp_tool_key(server: &str, tool: &str) -> String {
    let server: String =
        server.chars().map(|c| if c.is_alphanumeric() || c == '_' || c == '-' { c } else { '_' }).collect();
    format!("mcp__{server}__{tool}")
}

/// Settings > Agent controls, and a project's Agent controls.
pub fn view(s: &State, p: &Palette) -> El {
    if s.route != Route::Controls {
        let sub =
            "Defaults for this project's threads, on top of Settings. Each chat can change them from its Tools button.";
        return window_page([window_head(p, "Agent controls", sub, None), editor(s, p, false)]);
    }
    let sub = "What agents may use, and when they ask you first. Each project, and each chat from its Tools button, can change these.";
    col()
        .key("controls-page")
        .w_full()
        .h_full()
        .scroll(ScrollSpec { stick_bottom: false })
        .child(settings_page([page_head(p, "Agent controls", sub, None), editor(s, p, false)]))
}

/// `.tools-popover`: this chat's controls over the composer.
pub fn tools_popover(s: &State, p: &Palette) -> El {
    let close = row()
        .size(28.0, 28.0)
        .center()
        .radius(tokens::RADIUS_CONTROL)
        .hover_fill(p.sunken.c())
        .child(icon(&icons::CLOSE, 14.0, p.ink3.c()))
        .key("tools-close")
        .on_press(|s: &mut State| s.tools_open = false);
    let head = row()
        .w_full()
        .mb(8.0)
        .items_center()
        .child(label("THIS CHAT", sans(12.0, 18.0, 600.0).tracking(0.24), p.ink3.c()))
        .child(el().grow(1.0))
        .child(close);
    let body = col()
        .key("tools-scroll")
        .w_full()
        .shrink()
        .min_h(0.0)
        .scroll(ScrollSpec { stick_bottom: false })
        .child(col().w_full().padding(12.0).child(head).child(editor(s, p, true)));
    elevate(
        col().w(400.0).max_h(560.0).radius(tokens::RADIUS_CARD).fill(p.raised.c()).clip_rounded(tokens::RADIUS_CARD),
        p.group,
    )
    .child(body)
    .anchored_fit(s.at("composer-box"), Side::Top, Align::Start, 8.0)
    .modal(true, |s: &mut State| s.tools_open = false)
    .key("tools-popover")
}
