import { IMAGE_INLINE_BYTES } from "@farstep/contract/Thread";
import * as Base64 from "effect/encoding/Base64";
import { quote } from "./Box.ts";

/**
 * The shell scripts behind the workspace tools of a Mode A agent (adapter/Pi.ts), and how their
 * output reads for the model. Pure, so the tests run the scripts on a real shell.
 */

/** How long one command may run, in seconds. */
export const COMMAND_SECONDS = { usual: 300, most: 1800 } as const;

/** What the model gets of a long output: its start says what ran, its end how it went. */
const OUTPUT = { first: 6000, last: 22_000 } as const;

/** What `timeout` answers for a command that it ended. */
const TIMED_OUT = 124;

const seconds = (asked: number | undefined) =>
  Math.min(Math.max(1, Math.round(asked ?? COMMAND_SECONDS.usual)), COMMAND_SECONDS.most);

const sessionFile = (id: string) => `/tmp/running-${id}`;

const endedFile = (id: string) => `/tmp/ended-${id}`;

/** All that a command writes. */
export const outputFile = (id: string) => `/tmp/command-${id.replaceAll("-", "")}`;

/** Its exit code, for `awaitCommandsScript`. */
const exitFile = (id: string) => `${outputFile(id)}.exit`;

/** Print the file `$F`, without the middle of a long one. */
const SHOW = [
  `size=$(wc -c < "$F")`,
  `if [ "$size" -le ${OUTPUT.first + OUTPUT.last} ]; then cat "$F"; else`,
  `head -c ${OUTPUT.first} "$F"`,
  `printf '\\n\\n[%s bytes left out here. The whole output is in %s]\\n\\n' "$((size - ${OUTPUT.first + OUTPUT.last}))" "$F"`,
  `tail -c ${OUTPUT.last} "$F"`,
  `fi`,
];

/**
 * Run a command with bash and a time limit. Its output goes to a file: a server that it leaves
 * in the background keeps the file open and not this call, which would wait for it for ever.
 * The command is a file too: as an argument, `pkill -f server.js` would find and end itself.
 * It has a session of its own, whose number it writes down for `endCommandScript` and only then
 * looks for the mark of an end, so an end that comes while it starts is not missed.
 */
export const commandScript = (id: string, command: string, asked?: number) =>
  [
    `F=${outputFile(id)}`,
    `printf %s ${quote(Base64.encode(command))} | base64 -d > "$F.sh"`,
    `setsid -w sh -c 'echo $$ > ${sessionFile(id)}; [ -e ${endedFile(id)} ] || exec timeout -k 5 ${seconds(asked)} bash "$1"' sh "$F.sh" > "$F" 2>&1 < /dev/null`,
    `code=$?`,
    `echo $code > ${exitFile(id)}`,
    `rm -f "$F.sh" ${sessionFile(id)} ${endedFile(id)}`,
    ...SHOW,
    `exit $code`,
  ].join("\n");

/** Until when a command can run, with some time for its end. */
export const endsBy = (from: number, asked?: number) => from + (seconds(asked) + 60) * 1000;

/** How long one `awaitCommandsScript` waits. */
const AWAIT_SECONDS = 20;

/**
 * Wait some seconds for the first of these commands to end. Prints its id, its exit code and its
 * output (`endedIn`), or nothing while all of them run. A code of "gone": it was cut off.
 */
export const awaitCommandsScript = (ids: ReadonlyArray<string>) =>
  [
    `ended() { echo "$1 $2"; F=$3`,
    `if [ -f "$F" ]; then`,
    ...SHOW,
    `fi`,
    `exit 0`,
    `}`,
    `for _ in $(seq ${AWAIT_SECONDS * 2}); do`,
    ...ids.flatMap((id) => [
      `S=$(cat ${sessionFile(id)} 2>/dev/null)`,
      `runs=; [ -n "$S" ] && pgrep -s "$S" > /dev/null && runs=yes`,
      // Read after the look at its processes: it writes the code after they ended.
      `[ -s ${exitFile(id)} ] && ended ${id} "$(cat ${exitFile(id)})" ${outputFile(id)}`,
      // With no session file, its shell is about to write the code, or was cut off with the rest.
      `[ -z "$runs" ] && sleep 1 && { [ -s ${exitFile(id)} ] || ended ${id} gone ${outputFile(id)}; }`,
    ]),
    `sleep 0.5`,
    `done`,
  ].join("\n");

/** What `awaitCommandsScript` found, or null. */
export const endedIn = (output: string) => {
  const [head = "", id = "", code = ""] = /^(\S+) (\d+|gone)\n/.exec(output) ?? [];

  return head === ""
    ? null
    : { id, exitCode: code === "gone" ? null : Number(code), output: output.slice(head.length) };
};

/** The end of what a command wrote up to now. */
export const outputSoFarScript = (id: string) =>
  `tail -c 2000 ${outputFile(id)} 2>/dev/null || true`;

/**
 * End the command of `commandScript` and what it started: asked first, and killed after two
 * seconds. Servers that earlier commands left in the background go on.
 */
export const endCommandScript = (id: string) =>
  [
    `touch ${endedFile(id)}`,
    `S=$(cat ${sessionFile(id)} 2>/dev/null) || exit 0`,
    `[ -n "$S" ] || exit 0`,
    `kill -s TERM -- "-$S" 2>/dev/null`,
    `for _ in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20; do`,
    `pgrep -s "$S" > /dev/null || break`,
    `sleep 0.1`,
    `done`,
    // The session, not only the group: a shell with job control makes groups of its own.
    `pkill -KILL -s "$S"`,
    `exit 0`,
  ].join("\n");

const LEFT_OUT =
  /\n\n\[\d+ bytes left out here\. The whole output is in (\/tmp\/command-\w+)\]\n\n/g;

/** What decoding puts in the place of a byte that is no text: three bytes for each one. */
const NOT_TEXT = /\uFFFD/g;

/**
 * The two parts of a `commandText` whose middle `commandScript` left out, and the file that it
 * names. Only a line at the place where the script writes it counts: a command can print one too.
 */
export const leftOutIn = (text: string) => {
  const status = /^exit \d+\n/.exec(text)?.[0].length;

  if (status === undefined) return null;

  for (const found of text.matchAll(LEFT_OUT)) {
    const head = text.slice(status, found.index);
    const bytes = new TextEncoder().encode(head).length;
    const added = (head.match(NOT_TEXT)?.length ?? 0) * 2;

    if (bytes >= OUTPUT.first && bytes - added <= OUTPUT.first)
      return {
        before: text.slice(0, found.index),
        after: text.slice(found.index + found[0].length),
        log: found[1] ?? null,
      };
  }

  return null;
};

export const commandText = (
  out: { readonly exitCode: number; readonly output: string },
  asked?: number,
) =>
  out.exitCode === TIMED_OUT
    ? `exit ${TIMED_OUT}\n${out.output}\n[Stopped after ${seconds(asked)} seconds. Start a server in the background with "&", and give longer work a higher timeout_seconds.]`
    : `exit ${out.exitCode}\n${out.output}`;

/** How much of a file one read gives. */
const READ = { lines: 2000, characters: 60_000, lineLength: 2000 } as const;

const FAIL = `import sys
def fail(text):
    print(text)
    sys.exit(1)
`;

const python = (body: string, args: ReadonlyArray<string>) =>
  `python3 - ${args.map(quote).join(" ")} <<'PY'\n${FAIL}${body}\nPY`;

/** A part of a text file with line numbers, and how to read on when there is more. */
export const readScript = (path: string, offset = 1, limit: number = READ.lines) =>
  python(
    `import os
path, start, count = sys.argv[1], max(1, int(sys.argv[2])), max(1, int(sys.argv[3]))
if os.path.isdir(path):
    names = sorted(name + "/" if os.path.isdir(os.path.join(path, name)) else name for name in os.listdir(path))
    print("\\n".join([path + " is a folder:"] + names[:300]))
    sys.exit(0)
if not os.path.exists(path):
    fail("There is no file " + path + ".")
data = open(path, "rb").read()
if b"\\0" in data[:8000]:
    fail(path + " is not a text file (" + str(len(data)) + " bytes).")
lines = data.decode("utf-8", "replace").split("\\n")
if lines[-1] == "":
    lines.pop()
shown, size, last = [], 0, start - 1
for number, line in enumerate(lines[start - 1:start - 1 + count], start):
    if len(line) > ${READ.lineLength}:
        line = line[:${READ.lineLength}] + " [line cut]"
    size += len(line) + 8
    if size > ${READ.characters} and shown:
        break
    shown.append(str(number).rjust(6) + "\\t" + line)
    last = number
print("\\n".join(shown) if shown else "(no lines here)")
if last < len(lines) or start > 1:
    more = " Read on with offset " + str(last + 1) + "." if last < len(lines) else ""
    print("\\n[Lines " + str(start) + " to " + str(last) + " of " + str(len(lines)) + "." + more + "]")`,
    [path, String(Math.round(offset)), String(Math.round(limit))],
  );

/** What `readScript` says of a folder, for files that are not in a workspace. */
export const folderText = (path: string, names: ReadonlyArray<string>) =>
  [`${path} is a folder:`, ...names.slice(0, 300)].join("\n");

/** What `readScript` says of a text file, for files that are not in a workspace. */
export const readText = (text: string, offset = 1, limit: number = READ.lines) => {
  const start = Math.max(1, Math.round(offset));
  const lines = text.split("\n");

  if (lines.at(-1) === "") lines.pop();

  const shown: Array<string> = [];
  let size = 0;

  for (const whole of lines.slice(start - 1, start - 1 + Math.max(1, Math.round(limit)))) {
    const line =
      whole.length > READ.lineLength ? `${whole.slice(0, READ.lineLength)} [line cut]` : whole;

    size += line.length + 8;

    if (size > READ.characters && shown.length > 0) break;

    shown.push(`${String(start + shown.length).padStart(6)}\t${line}`);
  }

  const last = start - 1 + shown.length;
  const body = shown.length === 0 ? "(no lines here)" : shown.join("\n");

  if (last >= lines.length && start === 1) return `${body}\n`;

  const more = last < lines.length ? ` Read on with offset ${last + 1}.` : "";

  return `${body}\n\n[Lines ${start} to ${last} of ${lines.length}.${more}]\n`;
};

const GLOB = /\*\*\/|\*\*|\*|\?|\{[^{}]*\}|[^*?{}]+|[{}]/g;

/** A glob as an extended regular expression. With no slash it fits a name at any depth. */
export const globPattern = (glob: string): string =>
  [...(glob.includes("/") ? glob.replace(/^\.?\//, "") : `**/${glob}`).matchAll(GLOB)]
    .map(([part]) => {
      if (part === "**/") return "(.*/)?";

      if (part === "**") return ".*";

      if (part === "*") return "[^/]*";

      if (part === "?") return "[^/]";

      if (part.length > 1 && part.startsWith("{"))
        return `(${part.slice(1, -1).split(",").map(literal).join("|")})`;

      return literal(part);
    })
    .join("");

const literal = (text: string) => text.replace(/[\\^$.|+()[\]{}*?]/g, "\\$&");

/** The files under a folder whose path fits a glob. */
export const globScript = (glob: string, path: string) =>
  [
    `cd ${quote(path)} || exit 1`,
    `find . \\( -name .git -o -name node_modules \\) -prune -o -type f -print | sed 's|^\\./||' | grep -E -e ${quote(`^${globPattern(glob)}$`)} | LC_ALL=C sort | sed "s|^|$PWD/|" | head -500`,
  ].join("\n");

/** The lines under a folder, or of a file, that fit a pattern of grep -E. */
export const grepScript = (pattern: string, path: string, glob: string | undefined) =>
  `grep -rnIE --exclude-dir=.git --exclude-dir=node_modules${glob === undefined ? "" : ` --include=${quote(glob)}`} -e ${quote(pattern)} -- ${quote(path)} | cut -c1-400 | head -300`;

const TYPE_ERRORS = "/opt/farstep/bin/type-errors";

/**
 * The script of a change, and then the type errors of a TypeScript file (workspace/bin/type-errors).
 * They come below what the change says, and never make it fail.
 */
export const thenTypeErrors = (path: string, script: string) =>
  /\.[cm]?tsx?$/.test(path)
    ? [
        "(",
        script,
        ") || exit $?",
        `[ ! -x ${TYPE_ERRORS} ] || ${TYPE_ERRORS} ${quote(path)} || true`,
      ].join("\n")
    : script;

/** Write a file from base64, so any character goes through the shell. */
export const writeScript = (path: string, base64: string) =>
  [
    `F=${quote(path)}`,
    `mkdir -p "$(dirname -- "$F")" && printf %s ${quote(base64)} | base64 -d > "$F"`,
  ].join("\n");

/**
 * Put new text in the place of old text. When the old text is not there, the answer shows the
 * lines that differ only in their spaces, which is the usual reason.
 */
export const editScript = (path: string, oldText: string, newText: string, all: boolean) =>
  python(
    `import json, os
path, all_of_them = sys.argv[1], sys.argv[2] == "all"
old, new = json.loads(${JSON.stringify(JSON.stringify([oldText, newText]))})
if not os.path.isfile(path):
    fail("There is no file " + path + ".")
if old == "":
    fail("old_text is empty. To make a file, use write.")
text = open(path, newline="").read()
found = text.count(old)
if found == 0:
    lines, wanted = text.split("\\n"), [" ".join(line.split()) for line in old.strip("\\n").split("\\n")]
    plain = [" ".join(line.split()) for line in lines]
    for at in range(len(lines) - len(wanted) + 1):
        if plain[at:at + len(wanted)] == wanted:
            fail("Not changed: old_text differs in its spaces from lines " + str(at + 1) + " to " + str(at + len(wanted)) + ", which are:\\n" + "\\n".join(lines[at:at + len(wanted)]))
    fail("Not changed: old_text is not in " + path + ". Read the file again.")
if found > 1 and not all_of_them:
    places, at = [], text.find(old)
    while at != -1 and len(places) < 20:
        places.append(str(text.count("\\n", 0, at) + 1))
        at = text.find(old, at + len(old))
    fail("Not changed: old_text is there " + str(found) + " times, at lines " + ", ".join(places) + ". Give more of the text around it, or set replace_all.")
open(path, "w", newline="").write(text.replace(old, new))
print("Changed " + str(found) + (" place." if found == 1 else " places."))`,
    [path, all ? "all" : "one"],
  );

const IMAGES: ReadonlyMap<string, string> = new Map([
  ["png", "image/png"],
  ["jpg", "image/jpeg"],
  ["jpeg", "image/jpeg"],
  ["gif", "image/gif"],
  ["webp", "image/webp"],
]);

/** The type of a picture that models can look at, from the name of the file; else null. */
export const imageTypeOf = (path: string) =>
  IMAGES.get(path.split(".").at(-1)?.toLowerCase() ?? "") ?? null;

export const tooLarge = (path: string, limit: number) =>
  `${path} is larger than ${limit / 1_000_000} MB. Make a smaller picture first.`;

/** The bytes of a picture as base64. */
export const imageScript = (path: string) =>
  [
    `F=${quote(path)}`,
    `[ -f "$F" ] || { echo "There is no file $F."; exit 1; }`,
    `[ "$(wc -c < "$F")" -le ${IMAGE_INLINE_BYTES} ] || { echo "${tooLarge("$F", IMAGE_INLINE_BYTES)}"; exit 1; }`,
    `base64 -w0 -- "$F"`,
  ].join("\n");

export const BLIND =
  "Your model cannot see pictures. Check the page with `browser snapshot`, and measure what matters (sizes, overflow, colors) with `browser eval`. Do not say that you looked at the picture.";
