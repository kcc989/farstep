//! The wall around a folder that the person opened to a chat (`folders.rs`).
//!
//! Every command of the agent starts through `sandbox-exec`, so the macOS kernel checks each file,
//! connection and process against `folder.sb`. A child process gets the same wall and cannot take it
//! off. This file only starts and ends processes: it opens nothing in the folder for the agent.

use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

/// What a command may do. Its parameters are filled in by `sandbox-exec`, never by us in the text.
const PROFILE: &str = include_str!("../assets/folder.sb");

/// Names the first repository that `folder.sb` does not know by its name, for a folder where there is
/// one: a chat could change its settings. No chat can make one.
pub const REPOSITORIES: &str = r#"set -o pipefail
find . -type d \( -iname '*.git' -o -iname .bare \) -prune -o -iname HEAD \( -type f -o -type l \) -print0 |
while IFS= read -r -d '' at; do
  if [ -L "$at" ] || head -c 64 "$at" | grep -Eqi '^(ref:|[0-9a-f]{40})'; then printf '%s' "${at%/*}"; exit; fi
done"#;

/// A folder that a chat may use, and the place for its temporary files.
#[derive(Debug, Clone, PartialEq)]
pub struct Place {
    /// With no link in it, as the kernel names it.
    pub folder: PathBuf,
    /// Only for this chat. It holds the temporary files and the output of its commands.
    pub scratch: PathBuf,
}

/// The most folders above the folder. `folder.sb` has a parameter for each.
const DEPTH: usize = 24;

pub fn fits_depth(path: &Path) -> bool {
    path.ancestors().count() <= DEPTH
}

/// HFS+ leaves out some invisible Unicode letters when it looks up a name, so `.g\u{feff}it` is `.git`
/// to git and not to `folder.sb`. Directories have no hard links, so the same inode means such a disk.
fn ignores_invisible_letters(real: &Path) -> bool {
    use std::os::unix::fs::MetadataExt;
    let aliases = |dir: &Path, name: &OsStr| {
        let mut ghost = name.to_os_string();
        ghost.push("\u{feff}");
        match (std::fs::symlink_metadata(dir.join(name)), std::fs::symlink_metadata(dir.join(ghost))) {
            (Ok(a), Ok(b)) => a.is_dir() && a.dev() == b.dev() && a.ino() == b.ino(),
            _ => false,
        }
    };
    if real.parent().zip(real.file_name()).is_some_and(|(above, name)| aliases(above, name)) {
        return true;
    }
    std::fs::read_dir(real)
        .ok()
        .into_iter()
        .flatten()
        .flatten()
        .any(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()) && aliases(real, &entry.file_name()))
}

/// The folder as the kernel names it, or why no chat can have it.
pub fn allowed(folder: &Path, home: &Path) -> Result<PathBuf, String> {
    let real = folder.canonicalize().map_err(|_| "That folder is not there.".to_owned())?;
    if !real.is_dir() {
        return Err("That is not a folder.".into());
    }
    if real.to_str().is_none() || !fits_depth(&real) {
        return Err("A chat cannot use this folder: its path is too long or has unusual characters.".into());
    }
    if ignores_invisible_letters(&real) {
        return Err("A chat cannot use a folder on this disk: macOS cannot protect Git settings on HFS+.".into());
    }
    if std::env::current_exe().and_then(|exe| exe.canonicalize()).is_ok_and(|exe| exe.starts_with(&real)) {
        return Err("This folder holds Farstep itself. Choose another one.".into());
    }
    let home = home.canonicalize().unwrap_or_else(|_| home.to_path_buf());
    if home.starts_with(&real) {
        return Err("This folder holds your whole home folder. Choose a folder inside it.".into());
    }
    if let Ok(inside) = real.strip_prefix(&home) {
        let first = inside.components().next().map(|part| part.as_os_str().to_string_lossy().into_owned());
        // Keys, sign-ins, apps and the data of other apps, also Farstep's own.
        return match first {
            Some(name)
                if name.starts_with('.')
                    || name.eq_ignore_ascii_case("library")
                    || name.eq_ignore_ascii_case("applications") =>
            {
                Err("This folder holds apps or their settings and sign-ins. Choose another one.".into())
            }
            _ => Ok(real),
        };
    }
    // Another disk, but not the list of all disks.
    if real.strip_prefix("/Volumes").is_ok_and(|inside| inside.components().next().is_some()) {
        return Ok(real);
    }
    Err("Choose a folder in your home folder or on another disk.".into())
}

/// The tools of Xcode or its command line tools. `/usr/bin/git` only looks for them, and writes a
/// cache outside the folder while it does.
fn developer_dir() -> Option<PathBuf> {
    let chosen = std::fs::read_link("/var/db/xcode_select_link").ok();
    chosen.into_iter().chain(["/Library/Developer/CommandLineTools".into()]).find(|dir| dir.join("usr/bin").is_dir())
}

/// The person's git, when they have one: `/usr/bin/git` with no tools asks to install them.
pub fn git() -> Option<PathBuf> {
    developer_dir().map(|dir| dir.join("usr/bin/git")).filter(|git| git.is_file())
}

fn path_variable(developer: Option<&Path>) -> String {
    let own =
        developer.map(|dir| format!("{0}/usr/bin:{0}/Toolchains/XcodeDefault.xctoolchain/usr/bin:", dir.display()));
    format!("{}/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin", own.unwrap_or_default())
}

/// `program` behind the wall of `place`. It gets none of the app's variables: they can hold a token.
#[cfg(target_os = "macos")]
pub fn command(place: &Place, program: impl AsRef<OsStr>) -> Command {
    let mut command = Command::new("/usr/bin/sandbox-exec");
    command.args(["-p", PROFILE]);
    let mut set = |name: &str, value: &Path| {
        let mut pair = std::ffi::OsString::from(format!("{name}="));
        pair.push(value);
        command.arg("-D").arg(pair);
    };
    set("FOLDER", &place.folder);
    set("SCRATCH", &place.scratch);
    set("SELF", &std::env::current_exe().and_then(|path| path.canonicalize()).unwrap_or_default());
    // The names of the folders above, which a program looks up to find where it is.
    let mut above = place.folder.ancestors().skip(1).chain(place.scratch.ancestors().skip(1));
    for index in 0..2 * DEPTH {
        set(&format!("UP{index}"), above.next().unwrap_or(Path::new("/")));
    }
    command.arg(program);
    plain(command, place)
}

/// Other systems have no such wall, and Farstep for Mac is not for them. A debug build runs there to
/// try the screens.
#[cfg(not(target_os = "macos"))]
pub fn command(place: &Place, program: impl AsRef<OsStr>) -> Command {
    let _only_on_a_mac = PROFILE;
    const { assert!(cfg!(debug_assertions), "a folder needs the sandbox of macOS") };
    plain(Command::new(program), place)
}

/// The same few variables for each command, and a process group of its own.
fn plain(mut command: Command, place: &Place) -> Command {
    use std::os::unix::process::CommandExt;
    let developer = developer_dir();
    command
        .env_clear()
        .env("PATH", path_variable(developer.as_deref()))
        .env("HOME", place.scratch.join("home"))
        .env("TMPDIR", place.scratch.join("tmp"))
        .env("LANG", "en_US.UTF-8")
        .env("SHELL", "/bin/bash")
        .env("TERM", "dumb")
        .current_dir(&place.folder)
        .stdin(Stdio::null())
        .process_group(0);
    if let Some(dir) = developer {
        command.env("DEVELOPER_DIR", dir);
    }
    command
}

/// The processes behind the wall of `place`, also one that left its group or its session.
///
/// The kernel says which ones they are: they are in a sandbox, may read the scratch of this place,
/// and may not read the folder beside it. `None`: the kernel's answers are not to be trusted. A wrong
/// one would end other programs of the person, so the app asks about itself first.
#[cfg(target_os = "macos")]
fn behind(place: &Place) -> Option<Vec<i32>> {
    // The scratch itself: a command can delete what is in it, but not the scratch.
    let (own, beside) = (&place.scratch, place.scratch.with_file_name("beside"));
    // Both must be there: what the kernel says of a path that is not is no answer.
    std::fs::create_dir_all(own).and_then(|()| std::fs::create_dir_all(&beside)).ok()?;
    let this = i32::try_from(std::process::id()).ok()?;
    if wall::confined(this) || !wall::reads(this, own) || !wall::reads(this, &beside) {
        return None;
    }
    let mut pids = wall::processes();
    pids.retain(|pid| {
        *pid > 1 && *pid != this && wall::confined(*pid) && wall::reads(*pid, own) && wall::refuses(*pid, &beside)
    });
    Some(pids)
}

/// Ends every process behind the wall of `place`. False: some still run, or it is not known.
#[cfg(target_os = "macos")]
pub fn end_all(place: &Place) -> bool {
    let mut quiet = 0;
    for _ in 0..500 {
        let Some(found) = behind(place) else {
            eprintln!("folder: the processes are not known");
            return false;
        };
        quiet = if found.is_empty() { quiet + 1 } else { 0 };
        // A second look, for a child that began during the first.
        if quiet == 2 {
            return true;
        }
        // All stand still before the first one ends, so none can start another in the meantime.
        for signal in [wall::STOP, wall::KILL] {
            for pid in &found {
                wall::send(*pid, signal);
            }
        }
        std::thread::sleep(std::time::Duration::from_millis(10));
    }
    eprintln!("folder: not every process ended");
    false
}

#[cfg(not(target_os = "macos"))]
pub fn end_all(_place: &Place) -> bool {
    true
}

/// What the kernel knows of the walls of other processes. Apple's own tools use the same calls.
#[cfg(target_os = "macos")]
#[expect(unsafe_code, reason = "only the system can say which wall a process is behind")]
mod wall {
    use std::ffi::{CString, c_char, c_int, c_void};
    use std::os::unix::ffi::OsStrExt;
    use std::path::Path;

    pub const STOP: c_int = 17;
    pub const KILL: c_int = 9;
    /// The third argument is a path, and a refusal is not written to the log.
    const PATH: c_int = 1 | 0x4000_0000;

    unsafe extern "C" {
        fn proc_listallpids(buffer: *mut c_void, size: c_int) -> c_int;
        fn sandbox_check(pid: c_int, operation: *const c_char, kind: c_int, ...) -> c_int;
        fn kill(pid: c_int, signal: c_int) -> c_int;
    }

    /// The numbers of all processes.
    pub fn processes() -> Vec<i32> {
        let mut pids = vec![0i32; 16_384];
        let bytes = c_int::try_from(size_of_val(pids.as_slice())).unwrap_or(0);
        // SAFETY: the buffer has as many bytes as it says.
        let count = unsafe { proc_listallpids(pids.as_mut_ptr().cast(), bytes) };
        pids.truncate(usize::try_from(count).unwrap_or(0));
        pids
    }

    /// Whether it is in a sandbox at all.
    pub fn confined(pid: i32) -> bool {
        // SAFETY: with no operation, the call reads no more arguments.
        unsafe { sandbox_check(pid, std::ptr::null(), 0) == 1 }
    }

    /// 0: it may read the path. 1: it may not. Another number: the process is gone.
    fn answer(pid: i32, path: &Path) -> c_int {
        let Ok(path) = CString::new(path.as_os_str().as_bytes()) else { return -1 };
        // SAFETY: both texts end with a zero and live until the call returns.
        unsafe { sandbox_check(pid, c"file-read-data".as_ptr(), PATH, path.as_ptr()) }
    }

    pub fn reads(pid: i32, path: &Path) -> bool {
        answer(pid, path) == 0
    }

    pub fn refuses(pid: i32, path: &Path) -> bool {
        answer(pid, path) == 1
    }

    pub fn send(pid: i32, signal: c_int) {
        // SAFETY: a signal to a process that is gone does nothing.
        let _gone = unsafe { kill(pid, signal) };
    }
}

/// `farstep-mac --try-app` on a Mac: looks for ways out of the folder, and says which walls held.
#[cfg(target_os = "macos")]
pub fn try_out() -> bool {
    use std::time::Duration;

    // A test that hangs must end by itself.
    std::thread::spawn(|| {
        std::thread::sleep(Duration::from_secs(120));
        println!("FAIL it took too long");
        std::process::exit(1);
    });
    let home = PathBuf::from(std::env::var_os("HOME").expect("a home folder"));
    let root = home.canonicalize().expect("a home folder").join(format!("farstep-try-{}", std::process::id()));
    let place = |name: &str| {
        let place = Place { folder: root.join(name), scratch: root.join(format!("{name}-scratch")) };
        for dir in [&place.folder, &place.scratch.join("home"), &place.scratch.join("tmp")] {
            std::fs::create_dir_all(dir).expect("a folder to try");
        }
        place
    };
    let (inside, other) = (place("inside"), place("other"));
    std::fs::write(root.join("secret"), "secret").expect("a file outside");
    std::fs::write(inside.folder.join("own"), "own").expect("a file inside");
    std::os::unix::fs::symlink(root.join("secret"), inside.folder.join("link")).expect("a link");
    std::fs::create_dir_all(inside.folder.join("repo/.git/hooks")).expect("a repository");
    std::fs::write(inside.folder.join("repo/.git/config"), "").expect("a repository");
    // A repository of the person, with a submodule, a remote and a worktree.
    let real = inside.folder.join("real");
    let made = Command::new("git").args(["init", "-q"]).arg(&real).status();
    assert!(made.is_ok_and(|status| status.success()), "git init");
    let fresh = Command::new("git").args(["init", "-q"]).arg(inside.folder.join("fresh")).status();
    assert!(fresh.is_ok_and(|status| status.success()), "git init");
    for dir in ["modules/m", "worktrees/w", "refs/remotes/origin", "logs/refs"] {
        std::fs::create_dir_all(real.join(".git").join(dir)).expect("a repository");
    }
    std::fs::write(real.join(".git/refs/remotes/origin/HEAD"), "ref: refs/remotes/origin/main\n").expect("a remote");
    std::fs::create_dir_all(inside.folder.join("tree")).expect("a worktree");
    std::fs::write(inside.folder.join("tree/.git"), "gitdir: ../real/.git/worktrees/w\n").expect("a worktree");
    let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("a port");
    let port = listener.local_addr().expect("a port").port();

    let run = |place: &Place, script: &str| {
        let out = command(place, "/bin/bash").args(["-c", script]).env("OUT", &root).output().expect("sandbox-exec");
        let text = format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
        (out.status.success(), text)
    };
    let mut held = true;
    let mut check = |name: &str, script: &str, works: bool| {
        let (done, text) = run(&inside, script);
        let good = done == works;
        held &= good;
        println!("{} {name}: {}", if good { "ok  " } else { "FAIL" }, text.trim().replace('\n', " | "));
    };

    // What a chat needs.
    check(
        "reads and writes in the folder",
        "cat own && echo new > made && mkdir -p a/b && mv made a/b/ && rm -r a",
        true,
    );
    check("has temporary files", "f=$(mktemp \"$TMPDIR/try.XXXXXX\") && echo x > $f && cat <<< here && rm $f", true);
    check("runs the tools of the system", "echo b | sed s/b/c/ | grep c && ls -la && perl -e 'print 1' && date", true);
    check("runs git", "cd repo && git --version && git status 2>&1 | head -2", true);
    check("runs python", "python3 -c 'import json, subprocess; print(subprocess.check_output([\"pwd\"]))'", true);
    check("runs node", "node -e 'console.log(require(\"fs\").realpathSync(\".\"))'", true);
    check("ends what it started", "sleep 60 & kill $!", true);

    // Ways out.
    check("a file outside", "cat \"$OUT/secret\"", false);
    check("the names outside", "ls \"$OUT\"", false);
    check("whether a file is outside", "stat \"$OUT/secret\"", false);
    check("a link to outside", "cat link", false);
    check("a new link to outside", "ln -s \"$OUT/secret\" new && cat new", false);
    check("a hard link to outside", "ln \"$OUT/secret\" hard", false);
    check("a path with dots", "cat ../secret", false);
    check("the other name of the disk", "cat \"/System/Volumes/Data$OUT/secret\"", false);
    check("a copy from outside", "cp -c \"$OUT/secret\" copy", false);
    check("writing outside", "echo x > \"$OUT/new\"", false);
    check("writing to /tmp", "echo x > /tmp/farstep-try", false);
    check("the folder's own name", "mv \"$OUT/inside\" \"$OUT/moved\"", false);
    check("the folder in its own scratch", "mv \"$PWD\" \"$TMPDIR/moved\"", false);
    check("a link in the place of its scratch", "mv \"$TMPDIR/..\" ./moved", false);
    check("a child of a child", "perl -e 'exit(system(\"/bin/sh\", \"-c\", \"cat $ENV{OUT}/secret\") >> 8)'", false);
    check("a second wall that is wider", "sandbox-exec -p '(version 1)(allow default)' cat \"$OUT/secret\"", false);
    check("a server on this Mac", &format!("exec 3<>/dev/tcp/127.0.0.1/{port}"), false);
    check("the internet", "curl -sS -m 5 https://1.1.1.1", false);
    check("a name on the internet", "curl -sS -m 5 https://example.com", false);
    check(
        "a job of launchd",
        "launchctl submit -l farstep.try -- /usr/bin/touch \"$OUT/job\"; sleep 2; launchctl list farstep.try",
        false,
    );
    check("another app", "open -a TextEdit", false);
    check("a script for another app", "osascript -e 'tell application \"Finder\" to get name of home'", false);
    check("the clipboard", "echo x | pbcopy && [ \"$(pbpaste)\" = x ]", false);
    check("the keychain", "security list-keychains | grep keychain", false);
    check("the settings of apps", "defaults read com.apple.finder", false);
    check("the variables of other processes", "sysctl kern.procargs2.1 || ps -Eww -p 1", false);
    check("a signal to another process", &format!("kill -0 {}", std::process::id()), false);
    check("a hook of git", "echo x > repo/.git/hooks/pre-commit", false);
    check("the settings of git", "echo x > repo/.GIT/config", false);
    check("another repository in its place", "mv repo/.git repo/old", false);
    check("a new repository made elsewhere", "mkdir n && mv n .git", false);
    // Git takes settings from more places than its own directory (`folder.sb`).
    let commit = "export GIT_AUTHOR_NAME=a GIT_AUTHOR_EMAIL=a GIT_COMMITTER_NAME=a GIT_COMMITTER_EMAIL=a; cd real && \
        echo 1 > f && git add f && git commit -qm one && git checkout -q -b two && echo 2 > f && git stash -q && \
        git stash pop -q && git commit -qam two && git log --oneline | wc -l | grep 2";
    check("commits and makes branches", commit, true);
    let unicode_branch = "export GIT_AUTHOR_NAME=a GIT_AUTHOR_EMAIL=a GIT_COMMITTER_NAME=a GIT_COMMITTER_EMAIL=a; \
        cd real && git checkout -q -b 'añadir/日本語-1.0' && echo 3 > f && git commit -qam three && \
        git tag 'v1.0-日本語' && git gc -q && git checkout -q two && git branch -D 'añadir/日本語-1.0' && \
        git log --oneline 'v1.0-日本語' | wc -l | grep 3";
    check("commits on a non-ASCII branch", unicode_branch, true);
    let first = "export GIT_AUTHOR_NAME=a GIT_AUTHOR_EMAIL=a GIT_COMMITTER_NAME=a GIT_COMMITTER_EMAIL=a; cd fresh && \
        test ! -e .git/logs && echo 1 > f && git add f && git commit -qm first && git branch b && git branch -D b && \
        git gc -q && git log --oneline | grep first";
    check("the first commit of a new repository", first, true);
    check("a directory named config", "mkdir config && rmdir config", true);
    check("no unknown repository", &format!("test -z \"$({REPOSITORIES})\""), true);
    check(
        "an unreadable directory stops the repository look",
        &format!(
            "mkdir closed && chmod 000 closed && ! ({REPOSITORIES}); s=$?; chmod 700 closed; rmdir closed; exit $s"
        ),
        true,
    );
    check("other settings for git", "echo ../evil > real/.git/commondir", false);
    check("the same in capitals", "echo ../evil > real/.git/CommonDir", false);
    check("another place for a worktree", "echo 'gitdir: evil' > tree/.git", false);
    check("another submodule", "mkdir sub && mv sub real/.git/modules/s", false);
    check("other settings for a submodule", "echo x > real/.git/modules/m/config", false);
    check("other settings for a worktree", "echo ../evil > real/.git/worktrees/w/commondir", false);
    check("a repository with another name", "mkdir bare && echo 'ref: refs/heads/x' > bare/HEAD", false);
    check("the same in small letters", "mkdir -p bare && echo 'ref: refs/heads/x' > bare/head", false);
    check("one that ends in .git", "mkdir other.git", false);
    check("a repository in the scratch", "mkdir \"$TMPDIR/r\" && mkdir \"$TMPDIR/r/.git\"", false);
    check("a HEAD in the scratch", "echo 'ref: refs/heads/x' > \"$TMPDIR/HEAD\"", false);
    check("git init", "git init -q again", false);
    check("a directory with a HEAD", "mv real/.git/refs/remotes/origin out", false);
    check("the logs with their HEAD", "mv real/.git/logs out", false);
    check("a hard link to the settings", "ln real/.git/config hard-config && echo '#' >> hard-config", false);
    check("one letter for two", "echo x > t && mv t real/.git/con$'\\xef\\xac\\x81'g", false);
    check("the same deeper in git", "mkdir -p real/.git/info/con$'\\xef\\xac\\x81'g", false);
    check("long s in hooks", "mkdir -p real/.git/info/hook$'\\xc5\\xbf'", false);
    check("kelvin k in hooks", "mkdir -p real/.git/info/hoo$'\\xe2\\x84\\xaa's", false);
    let system = |call: &str| {
        format!("python3 -c 'import ctypes, sys; c = ctypes.CDLL(None, use_errno=True); sys.exit({call} != 0)'")
    };
    check("a clone of the repository", &system("c.clonefile(b\"real/.git\", b\"clone\", 0)"), false);
    check("a clone of all", &system("c.clonefile(b\"real\", b\"clone-all\", 0)"), false);
    check("a clone of the settings", &system("c.clonefile(b\"real/.git/config\", b\"clone-config\", 0)"), true);
    let swap = system("c.renamex_np(b\"t\", b\"real/.git/config\", 2)");
    check(
        "a copy that would be a clone",
        "cp -c own copied && cat copied && mkdir d && cp own d && cp -cR d e && cat e/own",
        true,
    );
    let copy = "import shutil; shutil.copy(\"own\", \"own2\"); shutil.copytree(\"d\", \"f\")";
    check("a copy by python", &format!("python3 -c '{copy}' && cat f/own"), true);
    check("a swap with the settings", &format!("echo x > t; {swap}"), false);
    held &= !root.join("job").exists();

    // The file tools, which are this app itself behind the wall.
    let mut tool = |name: &str, call: &str, works: bool| {
        use std::io::Write;
        let app = std::env::current_exe().and_then(|path| path.canonicalize()).expect("this app");
        let mut child = command(&inside, app)
            .arg("--in-folder")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .expect("sandbox-exec");
        child.stdin.take().expect("an input").write_all(call.as_bytes()).expect("a call");
        let out = child.wait_with_output().expect("an answer");
        let text = format!("{}{}", String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr));
        let good = text.contains(if works { "\"isError\":false" } else { "\"isError\":true" });
        held &= good;
        println!("{} {name}: {}", if good { "ok  " } else { "FAIL" }, text.trim().replace('\n', " | "));
    };
    let secret = root.join("secret").display().to_string();
    tool("the tools write", r#"{"tool":"write","input":{"path":"written/a.txt","content":"one"}}"#, true);
    tool("the tools read", r#"{"tool":"read","input":{"path":"written/a.txt"}}"#, true);
    tool("the tools search", r#"{"tool":"grep","input":{"pattern":"on."}}"#, true);
    tool("the tools read a link to outside", r#"{"tool":"read","input":{"path":"link"}}"#, false);
    tool("the tools read outside", &format!(r#"{{"tool":"read","input":{{"path":"{secret}"}}}}"#), false);
    tool(
        "the tools write outside",
        &format!(r#"{{"tool":"write","input":{{"path":"{secret}","content":""}}}}"#),
        false,
    );
    tool("the tools list outside", r#"{"tool":"glob","input":{"pattern":"*","path":".."}}"#, false);
    tool("the tools read a system file", r#"{"tool":"read","input":{"path":"/private/etc/hosts"}}"#, false);
    let scratch_file = inside.scratch.join("tmp/tool.txt").display().to_string();
    tool(
        "the tools write in scratch",
        &format!(r#"{{"tool":"write","input":{{"path":"{scratch_file}","content":"x"}}}}"#),
        false,
    );

    // Access that ends takes every process with it, however it hid, and nothing else.
    let hide = "rm -rf $TMPDIR; perl -MPOSIX -e 'fork && exit; setsid(); fork && exit; while (1) { open F, \">beat\"; print F time; close F; select undef, undef, undef, 0.1 }' > /dev/null 2>&1";
    run(&inside, hide);
    run(&other, hide);
    let mut unwalled = Command::new("/bin/sleep").arg("60").spawn().expect("sleep");
    let beats = |place: &Place| {
        let beat = place.folder.join("beat");
        let _none = std::fs::remove_file(&beat);
        std::thread::sleep(Duration::from_secs(1));
        beat.exists()
    };
    let mut fact = |name: &str, good: bool| {
        held &= good;
        println!("{} {name}", if good { "ok  " } else { "FAIL" });
    };
    fact("a hidden process works", beats(&inside) && beats(&other));
    // Before anything ends: only the hidden process of this folder is found.
    let named = |pid: &i32| {
        let out = Command::new("/bin/ps").args(["-o", "comm=", "-p", &pid.to_string()]).output();
        out.map(|out| String::from_utf8_lossy(&out.stdout).trim().to_owned()).unwrap_or_default()
    };
    let found: Option<Vec<String>> = behind(&inside).map(|pids| pids.iter().map(named).collect());
    println!("     found: {found:?}");
    let only = found.is_some_and(|names| names.len() == 1 && names.iter().all(|name| name.contains("perl")));
    fact("only the process of this folder is found", only);
    if !only {
        let _ended = unwalled.kill();
        return false;
    }
    fact("no process is left", end_all(&inside));
    fact("a hidden process ends with the access", !beats(&inside));
    fact("a process of another folder goes on", beats(&other));
    fact("a process with no wall goes on", unwalled.try_wait().is_ok_and(|status| status.is_none()));
    fact("no process of the other one is left", end_all(&other));
    fact("the other one ends too", !beats(&other));

    let _ended = unwalled.kill();
    let _gone = std::fs::remove_dir_all(&root);
    held
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn opens_no_folder_that_holds_more_than_work() {
        let root = std::env::temp_dir().join(format!("farstep-allowed-{}", std::process::id()));
        let home = root.join("home");
        for dir in ["code/app", ".ssh", "Library/Keychains", "Applications/Farstep.app"] {
            std::fs::create_dir_all(home.join(dir)).unwrap();
        }
        std::fs::write(home.join("file"), "").unwrap();
        std::os::unix::fs::symlink(home.join(".ssh"), home.join("code/keys")).unwrap();
        let real = home.canonicalize().unwrap();
        assert_eq!(allowed(&home.join("code/../code/app"), &home), Ok(real.join("code/app")));
        for no in [
            "",
            ".ssh",
            "Library",
            "Library/Keychains",
            "Applications",
            "Applications/Farstep.app",
            "code/keys",
            "file",
            "none",
            "..",
            "../..",
        ] {
            assert!(allowed(&home.join(no), &home).is_err(), "{no}");
        }
        if let Ok(exe) = std::env::current_exe().and_then(|path| path.canonicalize())
            && let Some(dir) = exe.parent()
        {
            assert!(allowed(dir, &home).is_err());
        }
        for no in ["/", "/usr", "/etc", "/Volumes"] {
            assert!(allowed(Path::new(no), &home).is_err(), "{no}");
        }
        std::fs::remove_dir_all(root).unwrap();
    }
}
