/**
 * The setup cache, after Claude Code on the web's environment caching. The
 * first container of an environment runs the setup script; what the script
 * wrote is then saved, and later containers restore it and skip the script.
 *
 * The container talks to SNAPSHOT_HOST over plain HTTP; the egress proxy
 * serves it from the Snapshots bucket. A key hashes everything the result
 * depends on: the script, the network policy, the repositories and their
 * lockfiles, and the image. So a change to any of them runs the script again.
 *
 * What is saved: every file and folder created or changed during the script
 * (by ctime, so package managers that keep archive mtimes are caught), outside
 * /proc, /sys, /dev, /run, /tmp, credentials and /workspace; and in each
 * repository, the files git ignores (node_modules, .venv, target), because a
 * fresh clone has none of them.
 */
import { quote } from "./Box.ts";

export const SNAPSHOT_HOST = "snapshots.farstep.internal";

/** Only a script that finishes this fast is cached, as on Claude Code on the web. */
export const CACHE_SECONDS = 300;

/** Bytes of one uploaded part: well under the Worker request body limit. */
export const PART_BYTES = 64 * 1024 * 1024;

/** Parts of one cache: 4 GiB in all. */
export const MAX_PARTS = 64;

/** Uploads at the same time. */
const LANES = 6;

/** `<environmentId>/<key>/<part or manifest>` as the container asks for it. */
export const parsePath = (pathname: string) => {
  const match = /^\/([A-Za-z0-9_-]{1,64})\/([0-9a-f]{32})\/(manifest|\d{1,2})$/.exec(pathname);

  if (match === null) return null;

  const part = match[3] ?? "";

  if (part !== "manifest" && Number(part) >= MAX_PARTS) return null;

  return { environmentId: match[1] ?? "", key: match[2] ?? "", part };
};

export const LOCKFILES = [
  "package-lock.json",
  "npm-shrinkwrap.json",
  "bun.lock",
  "bun.lockb",
  "yarn.lock",
  "pnpm-lock.yaml",
  "requirements*.txt",
  "poetry.lock",
  "uv.lock",
  "Pipfile.lock",
  "Cargo.lock",
  "go.sum",
  "Gemfile.lock",
  "composer.lock",
].join(" ");

/** Paths never saved: kernel views, scratch, the proxy CA, sign-ins and the repositories. */
const PRUNE = [
  "/proc",
  "/sys",
  "/dev",
  "/run",
  "/tmp",
  "/workspace",
  "/var/farstep",
  "/var/cache/apt/archives",
  "/etc/cloudflare",
  "/usr/local/share/ca-certificates",
  "/etc/ssl/certs",
  "/root/.claude",
  "/root/.claude.json",
  "/root/.gemini",
  "/root/.codex",
  "/root/.config/gh",
  "/root/.git-credentials",
]
  .map((path) => `-path ${path}`)
  .join(" -o ");

/** A setup script that waits for something, such as an answer or a server, never ends. */
export const SETUP_MINUTES = 30;

/** In the output when the script was stopped, because its own exit code can be 124 too. */
export const SETUP_STOPPED = "farstep: setup stopped, too slow";

/** The step that runs the script. `timeout` leaves alone what a script in time leaves behind. */
const RUN = [
  "setup_from=$(date +%s)",
  `timeout -k 10 ${SETUP_MINUTES * 60} bash /var/farstep/setup.sh </dev/null || {`,
  `  code=$?; [ $(( $(date +%s) - setup_from )) -lt ${SETUP_MINUTES * 60} ] || echo ${quote(SETUP_STOPPED)} >&2`,
  "  exit $code; }",
];

export interface SetupOptions {
  /** The project's environment. Without one nothing is cached. */
  readonly environmentId: string | null;
  readonly script: string;
  /** Network policy and repositories, as JSON: part of the key. */
  readonly inputs: string;
}

/**
 * Shell lines that run the setup script in the primary repository, through
 * the cache. Run under `set -e`; only the script itself can fail them.
 */
export const setupLines = (options: SetupOptions): ReadonlyArray<string> => {
  if (options.script.trim() === "") return [];

  const write = `printf %s ${quote(options.script)} > /var/farstep/setup.sh`;

  if (options.environmentId === null) return [write, ...RUN];

  const base = `http://${SNAPSHOT_HOST}/${options.environmentId}`;

  return [
    write,
    `SNAP=${quote(base)}`,
    // The image part: the OS, Node and the vendor CLIs.
    "KEY=$( { printf %s " +
      quote(options.inputs) +
      "; cat /var/farstep/setup.sh /etc/debian_version; node --version; " +
      "ls -l --time-style=+%s /usr/local/lib/node_modules /root/.local/bin; " +
      `for d in /workspace/*/; do (cd "$d" && cat ${LOCKFILES} 2>/dev/null) || true; done; } | sha256sum | cut -c1-32)`,
    'restore() { n=$(curl -fsS "$SNAP/$KEY/manifest") || return 1; ' +
      'i=0; while [ "$i" -lt "$n" ]; do curl -fsS "$SNAP/$KEY/$i" || return 1; i=$((i+1)); done; }',
    // A missing or cut-off cache leaves tar with no or broken gzip input, so it fails.
    "if restore 2>/dev/null | tar -xzf - -C / 2>/dev/null; then",
    '  echo "farstep: setup cache $KEY restored" >&2',
    "else",
    "  touch /var/farstep/setup-start",
    ...RUN.map((line) => `  ${line}`),
    "  if [ $(( $(date +%s) - setup_from )) -le " + String(CACHE_SECONDS) + " ]; then",
    // `set -e` does not apply inside an if condition, so the steps are chained with &&.
    "    save() {",
    "      rm -f /tmp/farstep-snap* &&",
    `      { find / -xdev \\( ${PRUNE} \\) -prune -o -cnewer /var/farstep/setup-start -print0 > /tmp/farstep-snap.sys 2>/dev/null || true; } &&`,
    "      : > /tmp/farstep-snap.ws &&",
    `      for d in /workspace/*/; do (cd "$d" && git ls-files -z -o -i --exclude-standard --directory | xargs -0 -r -I{} printf '%s\\0' "$d{}") >> /tmp/farstep-snap.ws || true; done &&`,
    // GNU tar exits 1 when a file changed while it read; the copy is still usable.
    "      { tar -cf /tmp/farstep-snap.tar --ignore-failed-read --no-recursion --null -T /tmp/farstep-snap.sys 2>/dev/null; [ $? -le 1 ]; } &&",
    "      { tar -rf /tmp/farstep-snap.tar --ignore-failed-read --null -T /tmp/farstep-snap.ws 2>/dev/null; [ $? -le 1 ]; } &&",
    "      gzip -1 /tmp/farstep-snap.tar &&",
    `      split -b ${PART_BYTES} -d -a 2 /tmp/farstep-snap.tar.gz /tmp/farstep-snap.part. &&`,
    "      parts=$(ls /tmp/farstep-snap.part.* | wc -l) &&",
    `      [ "$parts" -le ${MAX_PARTS} ] &&`,
    // Two workspaces can save the same key. Each part is taken once, so the first part, sent alone,
    // decides whose cache it is, and the parts of two are never mixed.
    '      curl -fsS -T /tmp/farstep-snap.part.00 "$SNAP/$KEY/0" >/dev/null &&',
    // The exit code 255 stops xargs: after a failed part it starts no other.
    `      seq 1 $((parts-1)) | xargs -P ${LANES} -I N sh -c 'curl -fsS -T "$(printf "%s%02d" "$0" N)" "$1/N" >/dev/null || exit 255' /tmp/farstep-snap.part. "$SNAP/$KEY" &&`,
    '      curl -fsS -X PUT --data-binary "$parts" "$SNAP/$KEY/manifest" >/dev/null',
    "    }",
    '    if save; then echo "farstep: setup cache $KEY saved" >&2; else echo "farstep: setup cache not saved" >&2; fi',
    "    rm -f /tmp/farstep-snap*",
    "  else",
    '    echo "farstep: setup took over ' + String(CACHE_SECONDS) + 's, not cached" >&2',
    "  fi",
    "fi",
  ];
};
