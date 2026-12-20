/**
 * `farstep connect <claude|chatgpt|antigravity>`: the provider's sign-in on this machine,
 * where the browser is.
 *
 * It runs the provider's own unmodified CLI (`claude setup-token`, `codex login`,
 * `agy login`). The CLI opens the consent page and takes the browser's answer on localhost
 * itself, so there is no workspace to start and no code to copy. What the CLI makes (a
 * token, `auth.json`, the `.gemini` folder) goes to the server through StartAuth with
 * method "token". Each CLI gets a temporary home, so its sign-in on this machine stays as
 * it is and the server gets tokens of its own.
 */
import * as Effect from "effect/Effect";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

/* oxlint-disable no-control-regex -- Terminal escape sequences begin with ESC (0x1b); matching that control character is the purpose of plainText. */
/** Terminal output as text: cursor moves that stand for spaces become spaces, other escapes go. */
export const plainText = (raw: string) =>
  raw
    .replaceAll(/\x1b\[(\d*)C/g, (_match, count: string) => " ".repeat(Number(count) || 1))
    .replaceAll(/\x1b\[\d*G/g, " ")
    .replaceAll(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    .replaceAll(/\x1b\[[0-9;?<>=]*[ -/]*[@-~]/g, "")
    .replaceAll(/\x1b[()][A-Z0-9]/g, "")
    .replaceAll(/\x1b./g, "");

/** The link a terminal hyperlink carries: whole, where the shown text can be cut or wrapped. */
const HYPERLINK = /\x1b\]8;[^;\x07\x1b]*;(https:\/\/[^\x07\x1b]+)(?:\x07|\x1b\\)/;
/* oxlint-enable no-control-regex */

/** A whole token: the terminal has printed what follows it, so it is not cut short. */
const TOKEN = /(sk-ant-oat[0-9A-Za-z_-]{20,})(?=[^0-9A-Za-z_-])/;

/** A link shown as text, with the space or line end that says it is whole. */
const SHOWN_LINK = /(https:\/\/[^\s"'<>]+)\s/;

/** What the sign-in output holds so far: the consent page link and, at the end, the token. */
export const scan = (output: string) => {
  const text = plainText(output);

  return {
    url: HYPERLINK.exec(output)?.[1] ?? SHOWN_LINK.exec(text)?.[1] ?? null,
    token: TOKEN.exec(text)?.[1] ?? null,
    failed: /OAuth error:\s*([^\r\n]+)/i.exec(text)?.[1]?.trim() ?? null,
  };
};

export class ConnectError extends Error {}

/** The pause between a pasted code and Enter: together, a terminal UI reads them as one paste. */
const ENTER_GAP_MS = 300;

const SIGN_IN_TIMEOUT_MS = 10 * 60 * 1000;

export interface Options {
  /** The command to run, for tests. */
  readonly command?: ReadonlyArray<string>;
  /** Called once with the consent page link, for a browser that did not open. */
  readonly onUrl: (url: string) => void;
}

interface Run {
  /** The CLI's name for people, and its command with a temporary home at `home`. */
  readonly name: string;
  readonly command: ReadonlyArray<string>;
  readonly env: (home: string) => Record<string, string>;
  /** What the sign-in made, read from the output so far; null while it is not there yet. */
  readonly fromOutput?: (output: string) => string | null;
  /** What the sign-in made, read from the temporary home after the CLI ended well. */
  readonly fromHome?: (home: string) => Promise<string>;
}

/**
 * Run a sign-in CLI in a terminal, in a temporary home, and return what it made. A code
 * typed on stdin goes to the CLI, for a browser on another machine.
 */
const signIn = (run: Run, options: Options) =>
  Effect.tryPromise({
    try: async () => {
      if (Bun.which(run.command[0] ?? "") === null)
        throw new ConnectError(
          `${run.name} is not installed on this machine (no \`${run.command[0]}\` on PATH). Install it, or use Connect on the Credentials page.`,
        );

      const home = await mkdtemp(path.join(tmpdir(), "farstep-connect-"));
      const decoder = new TextDecoder();
      const seen = { output: "", url: false };

      const { promise, resolve, reject } = Promise.withResolvers<string>();

      const child = Bun.spawn([...run.command], {
        env: { ...process.env, ...run.env(home) },
        terminal: {
          cols: 1000,
          rows: 50,
          data: (_terminal, data) => {
            seen.output += decoder.decode(data, { stream: true });

            const found = scan(seen.output);

            if (found.url !== null && !seen.url) {
              seen.url = true;
              options.onUrl(found.url);
            }

            const made = run.fromOutput?.(seen.output) ?? null;

            if (made !== null) resolve(made);
            else if (found.failed !== null) reject(new ConnectError(found.failed));
          },
        },
      });

      const typed = (chunk: Buffer) => {
        const text = chunk.toString().trim();

        if (text === "") return;

        child.terminal?.write(text);
        setTimeout(() => child.terminal?.write("\r"), ENTER_GAP_MS);
      };

      process.stdin.on("data", typed);

      const timer = setTimeout(
        () => reject(new ConnectError("The sign-in timed out. Try again.")),
        SIGN_IN_TIMEOUT_MS,
      );

      void child.exited.then((code) =>
        code === 0 && run.fromHome !== undefined
          ? run.fromHome(home).then(resolve, reject)
          : reject(
              new ConnectError(`${run.name} ended the sign-in with no result (exit ${code}).`),
            ),
      );

      try {
        return await promise;
      } finally {
        clearTimeout(timer);
        process.stdin.off("data", typed);
        process.stdin.pause();
        child.kill();
        child.terminal?.close();
        await rm(home, { recursive: true, force: true });
      }
    },
    catch: (error) => (error instanceof ConnectError ? error : new ConnectError(String(error))),
  });

/** The token `claude setup-token` prints. */
export const claudeToken = (options: Options) =>
  signIn(
    {
      name: "Claude Code",
      command: options.command ?? ["claude", "setup-token"],
      env: (home) => ({ CLAUDE_CONFIG_DIR: home }),
      fromOutput: (output) => scan(output).token,
    },
    options,
  );

/** The `auth.json` that `codex login` writes. Kept as a file, not in the system keyring. */
export const codexAuthFile = (options: Options) =>
  signIn(
    {
      name: "Codex",
      command: options.command ?? ["codex", "-c", "cli_auth_credentials_store=file", "login"],
      env: (home) => ({ CODEX_HOME: home }),
      fromHome: (home) =>
        readFile(path.join(home, "auth.json"), "utf8").catch(() => {
          throw new ConnectError("codex login ended, but it wrote no auth.json.");
        }),
    },
    options,
  );

/** The `.gemini` folder that `agy login` writes, as a gzip tar in base64. */
export const agyFolder = (options: Options) =>
  signIn(
    {
      name: "The Antigravity CLI",
      command: options.command ?? ["agy", "login"],
      env: (home) => ({ HOME: home }),
      fromHome: async (home) => {
        const tar = Bun.spawn(["tar", "-C", home, "-czf", "-", ".gemini"], { stderr: "ignore" });
        const bytes = await new Response(tar.stdout).arrayBuffer();

        if ((await tar.exited) !== 0 || bytes.byteLength === 0)
          throw new ConnectError(
            "agy login ended, but it left no .gemini folder: it keeps its sign-in somewhere else on this machine. Use Connect on the Credentials page.",
          );

        return Buffer.from(bytes).toString("base64");
      },
    },
    options,
  );
