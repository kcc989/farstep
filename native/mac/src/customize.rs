//! Skills, plugins and `.claude/settings.json` (`Skills.ts`, `client/Customize.ts`): what the
//! Skills and plugins screen writes into a project's (or the general) `.claude` folder.

use serde_json::{Map, Value};

use crate::files;

pub const SETTINGS_PATH: &str = ".claude/settings.json";

/// `review-pr`: lowercase letters, digits and hyphens, at most 64 (`SKILL_NAME`).
pub fn valid_skill_name(name: &str) -> bool {
    let mut chars = name.chars();
    chars.next().is_some_and(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
        && name.len() <= 64
        && chars.all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
}

/// `name@marketplace`.
pub fn valid_plugin_id(id: &str) -> bool {
    let part = |text: &str| {
        !text.is_empty() && text.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-'))
    };
    id.split_once('@').is_some_and(|(name, market)| part(name) && part(market))
}

/// A SKILL.md with its front matter.
pub fn skill_file(name: &str, description: &str, body: &str) -> String {
    let description = serde_json::to_string(description.trim()).unwrap_or_default();
    format!("---\nname: {}\ndescription: {description}\n---\n\n{}\n", name.trim(), body.trim())
}

/// The folder that holds a skill, or the file itself for agents and commands (`deletePath`).
pub fn delete_path(path: &str, skill: bool) -> String {
    if skill { path.strip_suffix("/SKILL.md").unwrap_or(path).to_owned() } else { path.to_owned() }
}

/// The settings text; `{}` when there is none yet.
pub fn read_settings(project_id: &str) -> Result<String, String> {
    match files::fetch(project_id, SETTINGS_PATH) {
        Ok(None) => Ok("{}".into()),
        Ok(Some(bytes)) => Ok(String::from_utf8_lossy(&bytes).into_owned()),
        Err(()) => Err("settings.json could not be read.".into()),
    }
}

/// Adds a plugin (with its marketplace's source) to the settings, or removes it.
pub fn with_plugin(text: &str, id: &str, source: &str, remove: bool) -> Result<String, String> {
    let Ok(Value::Object(mut json)) = serde_json::from_str::<Value>(text) else {
        return Err("settings.json must be a JSON object.".into());
    };
    let object_at = |json: &Map<String, Value>, key: &str| match json.get(key) {
        Some(Value::Object(map)) => map.clone(),
        _ => Map::new(),
    };
    let mut enabled = object_at(&json, "enabledPlugins");
    let mut known = object_at(&json, "extraKnownMarketplaces");
    if remove {
        enabled.shift_remove(id);
    } else {
        enabled.insert(id.to_owned(), Value::Bool(true));
        let marketplace = id.split_once('@').map(|(_, market)| market).unwrap_or_default();
        if !source.is_empty() {
            let github = source.split_once('/').is_some_and(|(owner, repo)| {
                let part = |t: &str| {
                    !t.is_empty() && t.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '.' | '-'))
                };
                part(owner) && part(repo)
            });
            let spec = if github {
                serde_json::json!({ "source": "github", "repo": source })
            } else {
                serde_json::json!({ "source": "git", "url": source })
            };
            known.insert(marketplace.to_owned(), serde_json::json!({ "source": spec }));
        }
    }
    json.insert("enabledPlugins".into(), Value::Object(enabled));
    json.insert("extraKnownMarketplaces".into(), Value::Object(known));
    let mut out = serde_json::to_string_pretty(&Value::Object(json)).unwrap_or_default();
    out.push('\n');
    Ok(out)
}

/// Checks the text is a JSON object before it replaces the settings.
pub fn checked_settings(text: &str) -> Result<String, String> {
    match serde_json::from_str::<Value>(text) {
        Ok(Value::Object(_)) => Ok(text.to_owned()),
        _ => Err("settings.json must be a JSON object.".into()),
    }
}

/// Limits for one skill archive (`client/SkillZip.ts`).
const ZIP_LIMIT: u64 = 30_000_000;
const UNZIPPED_LIMIT: u64 = 100_000_000;
const FILE_COUNT_LIMIT: usize = 500;

/// The `name` in a SKILL.md's front matter.
fn front_matter_name(text: &str) -> Option<String> {
    let rest = text.strip_prefix("---")?;
    let block = &rest[..rest.find("\n---")?];
    block.lines().find_map(|line| {
        let value = line.strip_prefix("name:")?.trim();
        Some(value.trim_matches(|c| c == '"' || c == '\'').to_owned())
    })
}

/// A folder name from free text, such as the archive's file name (`slug`).
fn slug(text: &str) -> String {
    let lower = text.to_lowercase();
    let lower = lower.strip_suffix(".zip").unwrap_or(&lower);
    let mut out = String::new();
    for c in lower.chars() {
        if c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' {
            out.push(c);
        } else if !out.ends_with('-') {
            out.push('-');
        }
    }
    out.trim_matches('-').chars().take(64).collect()
}

fn content_type(path: &str) -> &'static str {
    match path.rsplit('.').next().unwrap_or_default().to_lowercase().as_str() {
        "md" => "text/markdown",
        "txt" => "text/plain",
        "json" => "application/json",
        "py" => "text/x-python",
        "sh" => "text/x-shellscript",
        "js" => "text/javascript",
        "ts" => "text/typescript",
        "html" => "text/html",
        "csv" => "text/csv",
        "yaml" | "yml" => "text/yaml",
        _ => "application/octet-stream",
    }
}

/// Every regular file under `dir`, as (path inside the archive, full path). Links are skipped.
fn walk(dir: &std::path::Path, base: &std::path::Path, out: &mut Vec<(String, std::path::PathBuf)>) {
    let Ok(entries) = std::fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        let Ok(meta) = std::fs::symlink_metadata(&path) else { continue };
        if meta.is_dir() {
            walk(&path, base, out);
        } else if meta.is_file()
            && let Ok(relative) = path.strip_prefix(base)
        {
            out.push((relative.to_string_lossy().replace('\\', "/"), path));
        }
    }
}

/// The skills in an unpacked archive (`skillsOf`): each folder with a SKILL.md is a skill,
/// named by its front matter `name`, else its folder, else the archive. Returns
/// (name, [(path inside the skill, full path)]).
fn skills_of(
    files: &[(String, std::path::PathBuf)],
    archive: &str,
) -> Vec<(String, Vec<(String, std::path::PathBuf)>)> {
    let junk = |path: &str| path.starts_with("__MACOSX/") || path.split('/').any(|part| part == ".DS_Store");
    let files: Vec<&(String, std::path::PathBuf)> = files.iter().filter(|(path, _)| !junk(path)).collect();
    let mut roots: Vec<(String, String)> = files
        .iter()
        .filter(|(path, _)| path.rsplit('/').next() == Some("SKILL.md"))
        .map(|(path, full)| {
            let root = path.rsplit_once('/').map_or("", |(root, _)| root).to_owned();
            (root, std::fs::read_to_string(full).unwrap_or_default())
        })
        .collect();
    roots.sort_by_key(|(root, _)| std::cmp::Reverse(root.len()));
    let mut claimed = std::collections::HashSet::new();
    roots
        .into_iter()
        .map(|(root, text)| {
            let prefix = if root.is_empty() { String::new() } else { format!("{root}/") };
            let mine: Vec<(String, std::path::PathBuf)> = files
                .iter()
                .filter(|(path, _)| path.starts_with(&prefix) && !claimed.contains(path))
                .map(|(path, full)| (path[prefix.len()..].to_owned(), full.clone()))
                .collect();
            for (path, _) in &mine {
                claimed.insert(format!("{prefix}{path}"));
            }
            let named = front_matter_name(&text).unwrap_or_default();
            let name = if valid_skill_name(&named) {
                named
            } else {
                [slug(root.rsplit('/').next().unwrap_or_default()), slug(archive)]
                    .into_iter()
                    .find(|name| !name.is_empty())
                    .unwrap_or_else(|| "skill".into())
            };
            (name, mine)
        })
        .collect()
}

/// Unpacks a skill archive (.zip, as Claude exports skills) into `.claude/skills/<name>/`
/// (`UploadSkillZip`), with the system's `unzip`.
pub fn upload_skill_zip(scope: &str, zip: &std::path::Path) -> Result<Vec<String>, String> {
    let size = std::fs::metadata(zip).map_err(|_| "The archive could not be read.".to_owned())?.len();
    if size > ZIP_LIMIT {
        return Err("The archive is larger than 30 MB.".into());
    }
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_nanos());
    let dir = std::env::temp_dir().join(format!("farstep-skill-{}-{stamp}", std::process::id()));
    let result = (|| {
        std::fs::create_dir_all(&dir).map_err(|_| "Could not unpack the archive.".to_owned())?;
        let unpacked = std::process::Command::new("unzip")
            .arg("-qq")
            .arg(zip)
            .arg("-d")
            .arg(&dir)
            .status()
            .is_ok_and(|status| status.success());
        if !unpacked {
            return Err("This is not a .zip file, or it is damaged.".to_owned());
        }
        let mut files = Vec::new();
        walk(&dir, &dir, &mut files);
        if files.len() > FILE_COUNT_LIMIT {
            return Err(format!("An archive may hold {FILE_COUNT_LIMIT} files."));
        }
        let total: u64 = files.iter().filter_map(|(_, full)| std::fs::metadata(full).ok()).map(|m| m.len()).sum();
        if total > UNZIPPED_LIMIT {
            return Err("The archive is too large once unpacked.".into());
        }
        let archive = zip.file_name().map(|name| name.to_string_lossy().into_owned()).unwrap_or_default();
        let skills = skills_of(&files, &archive);
        if skills.is_empty() {
            return Err("The archive has no SKILL.md, so it holds no skill.".into());
        }
        for (name, entries) in &skills {
            for (path, full) in entries {
                let bytes = std::fs::read(full).map_err(|_| format!("{path} could not be read."))?;
                let target = format!(".claude/skills/{name}/{path}");
                if !files::put(scope, &target, &bytes, content_type(path)) {
                    return Err(format!("{target} was not uploaded."));
                }
            }
        }
        Ok(skills.into_iter().map(|(name, _)| name).collect())
    })();
    let _ = std::fs::remove_dir_all(&dir);
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_and_plugins() {
        assert!(valid_skill_name("review-pr") && !valid_skill_name("-x") && !valid_skill_name("Review"));
        assert!(valid_plugin_id("commit@claude-plugins") && !valid_plugin_id("commit"));
        let added = with_plugin("{\"a\":1}", "x@m", "owner/repo", false).unwrap();
        assert!(added.contains("\"x@m\": true") && added.contains("\"repo\": \"owner/repo\""));
        assert!(!with_plugin(&added, "x@m", "", true).unwrap().contains("\"x@m\""));
    }
}
