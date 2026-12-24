//! Agent controls (`Controls.ts`): the rows on Settings, and the editor for one layer on a
//! project's settings and in the composer's Tools pop-over. Each change saves at once; a
//! value set in a lower layer says where it came from, and Default hands it back.

use std::collections::BTreeMap;

use rune::{Align, El, PopupMenu, ScrollSpec, Side, Tx, col, el, row};

use super::flat;
use super::parts::{elevate, icon, label, window_head, window_page};
use crate::app::{State, controls_target, effort_label, resolve_controls, save_controls};
use crate::generated::color::{Rgba, Shadow};
use crate::generated::contract::{
    Controls, ControlsPatch, ControlsScope, ControlsView, CustomizationKind, Effort, McpConnectionStatus, ToolRule,
};
use crate::generated::icons;
use crate::generated::tokens::{self, Palette};
use crate::theme::{mono, sans};

/// `.switch-knob`'s `0 1px 2px rgb(0 0 0 / 0.2)`.
const KNOB: &[Shadow] =
    &[Shadow { x: 0.0, y: 1.0, blur: 2.0, spread: 0.0, color: Rgba::hex(0x000000, 0.2), inset: false }];

pub const EFFORTS: [Effort; 6] = [Effort::Off, Effort::Low, Effort::Medium, Effort::High, Effort::Xhigh, Effort::Max];

const EFFORT_HINT: &str = "How long the model thinks before it answers. More effort is slower and uses more tokens.";

const RULES: [ToolRule; 3] = [ToolRule::Allow, ToolRule::Ask, ToolRule::Deny];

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
    ControlsPatch { effort: None, web_search: None, go_on: None, skills: None, skill: None, servers: None, rules: None }
}

fn one(key: &str, value: Option<bool>) -> Option<BTreeMap<String, Option<bool>>> {
    Some(BTreeMap::from([(key.to_owned(), value)]))
}

/// `.controls-from`: "from Settings" when a lower layer set the value.
fn from_note(p: &Palette, scope: ControlsScope, source: Option<ControlsScope>) -> Option<El> {
    let source = source.filter(|source| *source != scope)?;
    Some(label(format!("from {}", scope_label(source)), sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()))
}

/// `.controls-section-title`: small, uppercase.
fn section_head(p: &Palette, title: &str, note: Option<El>) -> El {
    row()
        .gap(8.0)
        .items_center()
        .child(label(title.to_uppercase(), sans(tokens::TYPE_META, 18.75, 600.0).tracking(0.24), p.ink3.c()))
        .children(note)
}

/// `.controls-row-hint` as a `p`: 12px above and below.
fn hint_line(p: &Palette, text: &str) -> El {
    label(text, sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()).wrap().my(12.0)
}

/// `.switch`: ink when on, the track when off.
pub fn switch(p: &Palette, on: bool) -> El {
    let knob = elevate(el().size(16.0, 16.0).radius(tokens::RADIUS_PILL).fill(p.sheet.c()), KNOB)
        .absolute(if on { 17.0 } else { 3.0 }, 3.0);
    el().size(36.0, 22.0).radius(tokens::RADIUS_PILL).fill(if on { p.ink.c() } else { p.track.c() }).child(knob)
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
    let style = if tool { mono(tokens::TYPE_CODE, 18.75, 500.0) } else { sans(14.0, 21.0, 500.0) };
    col()
        .grow(1.0)
        .flex_basis(0.0)
        .min_w(0.0)
        .gap(2.0)
        .child(label(text, style, p.ink.c()).truncate())
        .children(hint.map(|hint| label(hint, sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c())))
}

/// A `select` at 13px: the sunken box with the up-down chevron.
fn select(p: &Palette, text: &str, width: Option<f32>) -> El {
    let base = row()
        .h(38.0)
        .px(8.0)
        .gap(6.0)
        .items_center()
        .radius(tokens::RADIUS_BUTTON)
        .fill(p.sunken.c())
        .border(1.0, p.line.c());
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

/// What a layer says about the tools of one row (`layerRule`).
#[derive(Clone, Copy, PartialEq, Debug)]
enum LayerRule {
    One(ToolRule),
    /// Two web rules that differ, from before they were one row.
    Mixed,
}

impl LayerRule {
    fn text(self) -> &'static str {
        match self {
            Self::One(rule) => rule_label(rule),
            Self::Mixed => "Mixed",
        }
    }
}

/// `webRuleOf`: a layer can hold a switch for the web, a rule for each tool, or all three.
fn layer_rule(layer: &Controls, keys: &[&str]) -> Option<LayerRule> {
    let of = |key: &str| layer.rules.as_ref().and_then(|rules| rules.get(key)).copied();
    if keys != WEB_KEYS {
        return of(keys.first()?).map(LayerRule::One);
    }
    if layer.web_search == Some(false) {
        return Some(LayerRule::One(ToolRule::Deny));
    }
    let (search, fetch) = (of(WEB_KEYS[0]), of(WEB_KEYS[1]));
    if search != fetch {
        return Some(LayerRule::Mixed);
    }
    search.or((layer.web_search == Some(true)).then_some(ToolRule::Allow)).map(LayerRule::One)
}

/// Sets the rule of a row in one layer (`webPatch` for the web). `None` takes it away.
fn rule_patch(keys: &[&str], rule: Option<ToolRule>) -> ControlsPatch {
    let mut patch = empty_patch();
    patch.rules = Some(keys.iter().map(|key| ((*key).to_owned(), rule)).collect());
    if keys == WEB_KEYS {
        patch.web_search = Some(rule.map(|rule| rule != ToolRule::Deny));
    }
    patch
}

/// One row of tools: where its rule comes from, and the choice of this layer (`ruleRow`).
fn rule_row(
    p: &Palette,
    view: &ControlsView,
    scope: ControlsScope,
    compact: bool,
    text: &str,
    tool: bool,
    keys: &[&str],
) -> El {
    let own = layer_of(view, scope).and_then(|layer| layer_rule(layer, keys));
    let project = view.project.as_ref().filter(|_| scope == ControlsScope::Chat);
    let general = (scope != ControlsScope::General).then_some(&view.general);
    let below = project.and_then(|layer| layer_rule(layer, keys)).or_else(|| layer_rule(general?, keys));
    let default = below.map_or("Default".to_owned(), |rule| format!("Default ({})", rule.text()));

    let anchor = format!("rule-{}", keys.join("-"));
    let keys_owned: Vec<String> = keys.iter().map(|key| (*key).to_owned()).collect();
    let shown = own.map_or(default.clone(), |rule| rule.text().to_owned());
    let pick = select(p, &shown, Some(96.0)).key(anchor.clone()).on_press(move |_: &mut State, tx: &mut Tx| {
        let keys = keys_owned.clone();
        let mut items = vec![("default".to_owned(), default.clone())];
        items.extend(RULES.map(|rule| (rule_id(rule).to_owned(), rule_label(rule).to_owned())));
        let selected = match own {
            None => "default",
            Some(LayerRule::One(rule)) => rule_id(rule),
            Some(LayerRule::Mixed) => "mixed",
        };
        tx.popup_menu(PopupMenu::picker(items, selected), anchor.as_str(), move |s: &mut State, picked, _| {
            let Some(picked) = picked else { return };
            let keys: Vec<&str> = keys.iter().map(String::as_str).collect();
            save_controls(s, rule_patch(&keys, RULES.into_iter().find(|rule| rule_id(*rule) == picked)));
        });
    });

    control_row(p, compact)
        .child(row_text(p, text, None, tool))
        .children(from_note(p, scope, source_of(view, |layer| layer_rule(layer, keys).is_some())))
        .child(pick)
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

/// The efforts of the model menu below the message box; `None` is the default.
pub fn chat_efforts() -> impl Iterator<Item = Option<Effort>> {
    std::iter::once(None).chain(EFFORTS.into_iter().map(Some))
}

/// Saves the effort picked for this chat.
pub fn set_chat_effort(s: &mut State, effort: Option<Effort>) {
    let mut patch = empty_patch();
    patch.effort = Some(effort);
    save_controls(s, patch);
}

fn default_effort_text(view: &ControlsView, scope: ControlsScope) -> String {
    let own = layer_of(view, scope).and_then(|layer| layer.effort);
    match resolve_controls(view).effort {
        Some(effort) if scope != ControlsScope::General && own.is_none() => {
            format!("Default ({})", effort_label(effort))
        }
        _ if scope == ControlsScope::General => "Auto".into(),
        _ => "Model default".into(),
    }
}

/// Every control for the layer on show: `ControlsEditor`.
pub fn editor(s: &State, p: &Palette, compact: bool) -> El {
    let (Some(view), Some((scope, ..))) = (s.data.controls.as_ref(), controls_target(s)) else {
        return label("Loading controls", sans(14.0, 21.0, 400.0), p.ink3.c());
    };
    let empty =
        Controls { effort: None, web_search: None, go_on: None, skills: None, skill: None, servers: None, rules: None };
    let own = layer_of(view, scope).unwrap_or(&empty);
    let effective = resolve_controls(view);
    let general = scope == ControlsScope::General;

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
    let skills_on = effective.skills;
    let skills = control_row(p, compact)
        .child(row_text(p, "Skills", (!compact).then_some("Agents load the project's skills when a task fits."), false))
        .children(from_note(p, scope, source_of(view, |l| l.skills.is_some())))
        .child(switch(p, skills_on).key("controls-skills").on_press(move |s: &mut State| {
            let mut patch = empty_patch();
            patch.skills = Some(Some(!skills_on));
            save_controls(s, patch);
        }));
    let goes_on = effective.go_on;
    let go_on = control_row(p, compact)
        .child(row_text(
            p,
            "Go on after a usage limit",
            (!compact).then_some("Work that a limit stopped goes on by itself when it resets."),
            false,
        ))
        .children(from_note(p, scope, source_of(view, |l| l.go_on.is_some())))
        .child(switch(p, goes_on).key("controls-go-on").on_press(move |s: &mut State| {
            let mut patch = empty_patch();
            patch.go_on = Some(Some(!goes_on));
            save_controls(s, patch);
        }));
    let capabilities = col().w_full().gap(8.0).child(section_head(p, "Capabilities", None)).child(go_on).child(skills);

    let mut sections = Vec::new();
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
            let tile = row()
                .size(40.0, 40.0)
                .center()
                .radius(tokens::RADIUS_BUTTON)
                .fill(p.sunken.c())
                .border(1.0, p.line.c())
                .child(label(monogram(&name), mono(tokens::TYPE_CODE, 14.0, 600.0), p.ink.c()));
            let mut expand = row()
                .grow(1.0)
                .flex_basis(0.0)
                .min_w(0.0)
                .gap(8.0)
                .items_center()
                .child(tile)
                .child(label(&name, sans(14.0, 21.0, 500.0), if on { p.ink.c() } else { p.ink3.c() }).truncate())
                .child(label(count, sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()));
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
                let rows = tools
                    .iter()
                    .map(|tool| rule_row(p, view, scope, compact, tool, true, &[&mcp_tool_key(&name, tool)]));
                block = block.child(col().ml(18.0).mt(6.0).gap(6.0).children(rows));
            }
            section = section.child(block);
        }
        sections.push(section);
    }

    // Built-in tools.
    let tools = RULE_GROUPS
        .iter()
        .flat_map(|(_, group)| group.iter())
        .map(|(text, keys)| rule_row(p, view, scope, compact, text, false, keys));
    sections.push(col().w_full().gap(8.0).child(section_head(p, "Built-in tools", None)).children(tools));

    // Foot: which layer this is, or why the last change failed, and Reset.
    let notice = match &s.controls_error {
        Some(error) => label(error, sans(tokens::TYPE_META, 18.75, 400.0), p.danger.c()),
        None => label(scope_hint(scope), sans(tokens::TYPE_META, 18.75, 400.0), p.ink3.c()),
    };
    let mut foot = row().w_full().gap(12.0).items_center().child(notice.shrink().wrap()).child(el().grow(1.0));
    if !general && !layer_empty(own, scope) {
        let (servers, rules, skill) = (keys(&own.servers), keys(&own.rules), keys(&own.skill));
        foot = foot.child(
            label("Reset to defaults", sans(14.0, 21.0, 400.0), p.signal.c()).key("controls-reset").on_press(
                move |s: &mut State| {
                    let patch = ControlsPatch {
                        effort: (scope != ControlsScope::Project).then_some(None),
                        web_search: Some(None),
                        go_on: Some(None),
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

fn keys<V>(map: &Option<BTreeMap<String, V>>) -> Vec<String> {
    map.as_ref().map(|map| map.keys().cloned().collect()).unwrap_or_default()
}

/// A project's effort is not set here, so it does not count.
fn layer_empty(layer: &Controls, scope: ControlsScope) -> bool {
    (layer.effort.is_none() || scope == ControlsScope::Project)
        && layer.web_search.is_none()
        && layer.go_on.is_none()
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

/// Project settings > Agent controls.
pub fn view(s: &State, p: &Palette) -> El {
    let sub =
        "Defaults for this project's threads, on top of Settings. Each chat can change them from its Tools button.";
    window_page([window_head(p, "Agent controls", sub, None), editor(s, p, false)])
}

/* ---------- Settings > Tools and Models ---------- */

/// Searching and reading pages are one thing to a person.
const WEB_KEYS: &[&str] = &["web_search", "web_fetch"];

type RuleRow = (&'static str, &'static [&'static str]);

/// `ruleGroups`: what agents may do, in the words of a person.
const RULE_GROUPS: [(&str, &[RuleRow]); 2] = [
    (
        "Workspace",
        &[
            ("Run commands", &["bash"]),
            ("Change files", &["edit"]),
            ("Read files", &["read"]),
            ("Search the web and read pages", WEB_KEYS),
            ("Run small programs that call tools", &["code_mode"]),
        ],
    ),
    (
        "GitHub and Linear",
        &[
            ("Read GitHub", &["github"]),
            ("Change GitHub", &["github_write"]),
            ("Read Linear", &["linear"]),
            ("Change Linear", &["linear_write"]),
        ],
    ),
];

/// Tools whose calls auto mode checks when they have no rule. The others only read.
fn is_guarded(keys: &[&str]) -> bool {
    keys.iter().any(|key| matches!(*key, "bash" | "edit"))
}

/// What a row offers. `None` is Auto: the tool has no rule, and auto mode checks each call.
fn rule_choices(keys: &[&str]) -> Vec<(Option<ToolRule>, &'static str)> {
    let rules = RULES.map(|rule| (Some(rule), rule_label(rule)));
    is_guarded(keys).then_some((None, "Auto")).into_iter().chain(rules).collect()
}

/// The choice of a row; `None` when its keys have different ones.
fn rule_of(own: &Controls, keys: &[&str]) -> Option<Option<ToolRule>> {
    match layer_rule(own, keys) {
        Some(LayerRule::Mixed) => None,
        Some(LayerRule::One(rule)) => Some(Some(rule)),
        None => Some((!is_guarded(keys)).then_some(ToolRule::Allow)),
    }
}

fn pick_rule(s: &mut State, keys: &[&str], rule: Option<ToolRule>) {
    // Where auto mode checks nothing, Allow is what a tool does with no rule.
    let kept = rule.filter(|rule| is_guarded(keys) || *rule != ToolRule::Allow);
    save_controls(s, rule_patch(keys, kept));
}

fn not_saved(s: &State, p: &Palette) -> Option<El> {
    s.controls_error.as_ref().map(|_| flat::bad(p, "Not saved. Try again."))
}

/// `ToolRules`: what every agent may do. A project or a chat can change it for itself.
pub fn tool_rules(s: &State, p: &Palette) -> Vec<El> {
    let Some(view) = &s.data.controls else {
        let text = if s.data.loaded { "Could not load what agents may do." } else { "Loading" };
        return vec![flat::note(p, text)];
    };
    RULE_GROUPS
        .iter()
        .enumerate()
        .map(|(index, (title, group))| {
            let rows = group.iter().map(|&(name, keys)| {
                let pick = flat::segments(p, &rule_choices(keys), rule_of(&view.general, keys), move |s, rule| {
                    pick_rule(s, keys, rule);
                });
                flat::line(p, None, name, "", [pick.key(format!("rule-{name}"))])
            });
            let foot = (index == 0).then(|| {
                flat::note(p, "Auto runs normal work and asks you about a call that could do harm you did not ask for. Agents always ask before they merge a change or edit a project's settings.").pt(4.0)
            });
            let failed = not_saved(s, p).filter(|_| index == 0);
            flat::section(p, title, None, [flat::rows(p, rows)].into_iter().chain(foot).chain(failed))
        })
        .collect()
}

/// Which skills are on for the scope of the Plugins page.
pub struct Switches {
    skill: BTreeMap<String, bool>,
    general: bool,
}

/// What a switch saves. In the general layer "on" is no answer, so that a project's own one counts.
fn switched(general: bool, on: bool) -> Option<bool> {
    if general && on { None } else { Some(on) }
}

/// The switch for all skills, why it did not save, and the switches of the skills while it is on.
/// A project shows what holds there: its own answer, or the general one.
pub fn skills_switches(s: &State, p: &Palette, general: bool) -> (Option<Switches>, Vec<El>) {
    let Some(view) = &s.data.controls else { return (None, Vec::new()) };
    let holds = resolve_controls(view);
    let on = holds.skills;
    let all = switch(p, on).key("use-skills").on_press(move |s: &mut State| {
        let mut patch = empty_patch();
        patch.skills = Some(switched(general, !on));
        save_controls(s, patch);
    });
    let line = flat::line(p, None, "Use skills", "Agents load a skill when a task fits it.", [all]);
    let lines = std::iter::once(line).chain(not_saved(s, p)).collect();
    (on.then_some(Switches { skill: holds.skill, general }), lines)
}

pub fn skill_switch(p: &Palette, switches: &Switches, name: &str) -> El {
    let on = switches.skill.get(name).copied().unwrap_or(true);
    let (key, general) = (name.to_owned(), switches.general);
    switch(p, on).key(format!("skill-{name}")).on_press(move |s: &mut State| {
        let mut patch = empty_patch();
        patch.skill = one(&key, switched(general, !on));
        save_controls(s, patch);
    })
}

/// `ThinkingSection`: how long agents think, unless a project or a chat says otherwise.
pub fn thinking(s: &State, p: &Palette) -> El {
    let effort = s.data.controls.as_ref().and_then(|view| view.general.effort);
    let sub = match effort {
        None => "Each model uses its own default.",
        Some(_) => "Longer is slower and uses more tokens.",
    };
    let pick = select(p, effort.map_or("Auto", effort_label), Some(130.0)).key("controls-effort").on_press(pick_effort);
    let row = flat::line(p, None, "How long agents think", sub, [pick]);
    flat::section(p, "Thinking", None, std::iter::once(row).chain(not_saved(s, p)))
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
        .child(label("THIS CHAT", sans(tokens::TYPE_META, 18.75, 600.0).tracking(0.24), p.ink3.c()))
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
