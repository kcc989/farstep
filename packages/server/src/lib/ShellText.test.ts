import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import * as ShellText from "./ShellText.ts";

const sh = (script: string) => execFileSync("sh", ["-lc", script], { encoding: "utf8" });

it("runs a command whose texts are too long for one script", () => {
  const dir = mkdtempSync(join(tmpdir(), "farstep-text-"));
  const system = "It's the prompt. ".repeat(3_000);
  const prompt = "Ein \u00fcberlanges Gespr\u00e4ch $HOME `x`. ".repeat(2_000);

  const texts = ShellText.make(join(dir, "text"));
  const words = [prompt, system, "short'", prompt].map(texts.word).join(" ");
  const { before, open } = texts.setup();

  before.forEach(sh);

  expect(sh(`${open}printf '%s|' ${words}`)).toBe(
    [prompt, system, "short'", prompt].map((text) => `${text}|`).join(""),
  );
  expect(readdirSync(dir)).toEqual([]);
});

it("keeps short texts in the script", () => {
  const texts = ShellText.make("/none/text");
  const text = "It's fine. ".repeat(200);
  const word = texts.word(text);
  const { before, open } = texts.setup();

  expect(before).toEqual([]);
  expect(sh(`${open}printf %s ${word}`)).toBe(text);
});
