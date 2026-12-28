//! Colors for code (`ui/Code.ts`): a small scanner that marks comments, strings, numbers and
//! keywords. It knows no grammar, so it never fails on half-written code.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Comment,
    String,
    Number,
    Keyword,
}

const KEYWORDS: &str = " abstract and as assert async await begin bool boolean break case catch char class const \
constructor continue crate def default defer del delete do done dyn echo elif else elsif end enum esac except export \
extends extern false fi final finally float fn for foreach from func function global go goto if impl implements import \
in include init instanceof int interface is lambda let local long loop match mod module move mut namespace new next nil \
None not null object of or override package pass private protected pub public raise readonly ref require return select \
self Self short static string struct super switch then this throw throws trait true True False try type typeof undefined \
unless unsafe until use using val var virtual void when where while with yield ";

const SQL_KEYWORDS: &str = " add all alter and as asc begin between by case commit create cross default delete desc \
distinct drop else end exists false foreign from full group having if in index inner insert into is join key left like \
limit not null offset on or order outer primary references returning right select set table then true union unique update \
using values view when where with ";

/// `#` starts a comment in these; in others it is a color, a heading or a private field.
const HASH: &str = " bash dockerfile elixir ex exs fish makefile nix perl pl properties py python r rb ruby sh shell \
shellscript toml yaml yml zsh ini conf graphql ";
const DASH: &str = " hs haskell lua sql psql postgres postgresql mysql sqlite elm ";
const SQL: &str = " sql psql postgres postgresql mysql sqlite ";
const MARKUP: &str = " html xml svg vue svelte astro ";
/// These are text, not code.
const PLAIN: &str = " text txt plain plaintext md markdown mdx console output log csv ";

/// The language of a file, from its name: the scanner reads extensions as names. Empty: none.
pub fn language_of_path(path: &str) -> String {
    let file = path.rsplit('/').next().unwrap_or(path).to_lowercase();
    match file.rsplit_once('.') {
        _ if file == "dockerfile" || file == "makefile" => file,
        Some((name, extension)) if !name.is_empty() => extension.to_owned(),
        _ => String::new(),
    }
}

fn has(list: &str, word: &str) -> bool {
    !word.is_empty() && list.contains(&format!(" {word} "))
}

/// The length of a comment at the start of `rest`; `before` is the character ahead of it.
fn comment_len(rest: &str, before: Option<char>, language: &str) -> Option<usize> {
    let line = || rest.find('\n').unwrap_or(rest.len());
    let to = |start: &str, end: &str| {
        rest.strip_prefix(start)
            .map(|inner| inner.find(end).map_or(rest.len(), |index| start.len() + index + end.len()))
    };
    if has(MARKUP, language) {
        return to("<!--", "-->").or_else(|| to("/*", "*/"));
    }
    if has(HASH, language) {
        let joined = before.is_some_and(|c| c.is_alphanumeric() || matches!(c, '_' | '$' | '&' | '{'));
        return (rest.starts_with('#') && !joined).then(line);
    }
    if has(DASH, language) {
        return if rest.starts_with("--") { Some(line()) } else { to("/*", "*/") };
    }
    // CSS has no line comments, and the slashes of an address are not one.
    if language != "css" && rest.starts_with("//") && before != Some(':') {
        return Some(line());
    }
    to("/*", "*/")
}

/// The length of a string at the start of `rest`, to its end or the end of the line.
fn string_len(rest: &str, language: &str) -> Option<usize> {
    let quote = rest.chars().next().filter(|c| matches!(c, '"' | '\'' | '`'))?;
    // A Rust lifetime is not a string.
    if quote == '\'' && matches!(language, "rust" | "rs") {
        let name = rest[1..].find(|c: char| !(c.is_alphanumeric() || c == '_')).unwrap_or(rest.len() - 1);
        if name > 0 && !rest[1 + name..].starts_with('\'') {
            return None;
        }
    }
    let mut escaped = false;
    for (index, c) in rest.char_indices().skip(1) {
        match c {
            _ if escaped => escaped = false,
            '\\' => escaped = true,
            '\n' if quote != '`' => return Some(index),
            c if c == quote => return Some(index + 1),
            _ => {}
        }
    }
    Some(rest.len())
}

/// Whether a file or a block is text to read, not code: its long lines wrap (`isPlain`).
pub fn is_plain(language: &str) -> bool {
    language.is_empty() || has(PLAIN, language)
}

/// The parts of `code` to color, in order. A language that is not named has none.
pub fn pieces(code: &str, language: &str) -> Vec<(std::ops::Range<usize>, Kind)> {
    let language = language.to_lowercase();
    if is_plain(&language) {
        return Vec::new();
    }
    let mut found = Vec::new();
    let mut at = 0;
    let mut before = None;
    while let Some(first) = code[at..].chars().next() {
        let rest = &code[at..];
        let (len, kind) = if let Some(len) = comment_len(rest, before, &language) {
            (len, Some(Kind::Comment))
        } else if let Some(len) = string_len(rest, &language) {
            (len, Some(Kind::String))
        } else if first.is_ascii_digit() {
            let end = rest.find(|c: char| !(c.is_ascii_alphanumeric() || matches!(c, '_' | '.')));
            (end.unwrap_or(rest.len()), Some(Kind::Number))
        } else if first.is_ascii_alphabetic() || matches!(first, '_' | '$') {
            let end = rest.find(|c: char| !(c.is_ascii_alphanumeric() || matches!(c, '_' | '$')));
            let word = &rest[..end.unwrap_or(rest.len())];
            let known = if has(SQL, &language) { has(SQL_KEYWORDS, &word.to_lowercase()) } else { has(KEYWORDS, word) };
            (word.len(), known.then_some(Kind::Keyword))
        } else {
            (first.len_utf8(), None)
        };
        if let Some(kind) = kind {
            found.push((at..at + len, kind));
        }
        before = code[at..at + len].chars().last();
        at += len;
    }
    found
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn colors_code_and_leaves_text() {
        let marked = |code: &str, language: &str| -> Vec<String> {
            pieces(code, language).into_iter().map(|(range, kind)| format!("{kind:?}:{}", &code[range])).collect()
        };
        assert_eq!(
            marked("const a = 'x\\'y'; // note\nlet b2 = 1.5", "ts"),
            ["Keyword:const", "String:'x\\'y'", "Comment:// note", "Keyword:let", "Number:1.5"]
        );
        assert_eq!(marked("see https://a.dev", "js"), Vec::<String>::new());
        assert_eq!(marked("fn f<'a>(x: &'a str)", "rust"), ["Keyword:fn"]);
        assert_eq!(marked("echo é # done", "sh"), ["Keyword:echo", "Comment:# done"]);
        assert_eq!(marked("SELECT 1 -- all", "sql"), ["Keyword:SELECT", "Number:1", "Comment:-- all"]);
        assert_eq!(marked("const a = 1", "text"), Vec::<String>::new());
    }
}
