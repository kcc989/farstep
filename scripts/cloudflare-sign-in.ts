/**
 * The browser sign-in to Cloudflare, for `bun run setup`:
 *
 *   bun scripts/cloudflare-sign-in.ts <profile>
 *
 * It is Alchemy's own OAuth sign-in, saved in the same Alchemy profile that the
 * deploy reads. Alchemy asks how to sign in and which permissions to request.
 * Here both answers are known, so only its other questions reach the person:
 * the approval in the browser, and the account when there is more than one.
 */
import type { OAuthScopeId } from "@alchemy.run/cloudflare/Auth/OAuthScopes";
import * as Alchemist from "alchemy/Alchemist";
import * as Interaction from "alchemy/Interaction";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

/** What Farstep needs in the account, and nothing else. Keep docs/self-host.md in step. */
export const SCOPES: ReadonlyArray<OAuthScopeId> = [
  // Who signed in, and which accounts there are to choose from.
  "user-details.read",
  "memberships.read",
  "account-settings.read",
  // The Workers, their containers, and the state that Alchemy keeps between deploys.
  "workers-scripts.read",
  "workers-scripts.write",
  "workers-scripts.bind",
  "containers.read",
  "containers.write",
  "secrets-store.read",
  "secrets-store.write",
  // Files, stored code and memory, and the gateway for model calls.
  "workers-r2.read",
  "workers-r2.write",
  "artifacts.read",
  "artifacts.write",
  "aig.read",
  "aig.write",
  // The tokens for the cost page and for deploys of your projects
  // (scripts/cloudflare-tokens.ts). A new token can hold only what this sign-in has.
  "account_api_tokens:create",
  "account-analytics.read",
  "workers-kv-storage.read",
  "workers-kv-storage.write",
  "d1.read",
  "d1.write",
  "queues.read",
  "queues.write",
  // Your own domain.
  "zone.read",
  "dns.read",
  "dns.write",
  "workers-routes.read",
  "workers-routes.write",
  // Cloudflare Access.
  "access.read",
  "access.write",
];

/** Alchemy's questions, by their text. A question it renames goes to the person again. */
const METHOD = "Cloudflare authentication method";
const SCOPE_SET = "Cloudflare OAuth scopes";
const SCOPE_LIST = "Select OAuth scopes";

const choice = <Value>(
  options: ReadonlyArray<{ readonly value: Value }>,
  wanted: string,
): Value | undefined => options.find((option) => String(option.value) === wanted)?.value;

/** Answers the questions above, and passes every other one on. */
export const withAnswers = (
  interaction: Interaction.Interaction["Service"],
): Interaction.Interaction["Service"] => ({
  ...interaction,
  prompt: {
    ...interaction.prompt,
    select: (options) => {
      const wanted = new Map([
        [METHOD, "oauth"],
        [SCOPE_SET, "custom"],
      ]).get(options.message);

      const answer = wanted === undefined ? undefined : choice(options.options, wanted);

      return answer === undefined ? interaction.prompt.select(options) : Effect.succeed(answer);
    },
    multiSelect: (options) => {
      if (options.message !== SCOPE_LIST) return interaction.prompt.multiSelect(options);

      const answers = SCOPES.flatMap((scope) => choice(options.options, scope) ?? []);

      return answers.length === SCOPES.length
        ? Effect.succeed(answers)
        : interaction.prompt.multiSelect(options);
    },
  },
});

const signIn = (profile: string) =>
  Alchemist.Profile.configure({ profile, provider: "Cloudflare", action: "add" }).pipe(
    Effect.provide(
      Layer.effect(Interaction.Interaction, Effect.map(Interaction.Interaction, withAnswers)).pipe(
        Layer.provide(Interaction.layer()),
      ),
    ),
    Effect.provide(Alchemist.layer()),
    Effect.scoped,
  );

if (import.meta.main) {
  const profile = process.argv[2];

  if (profile === undefined) throw new Error("Usage: bun scripts/cloudflare-sign-in.ts <profile>");

  await Effect.runPromise(signIn(profile)).catch((error: Error) => {
    console.error(`  ${error.message}`);
    process.exit(1);
  });
  process.exit(0);
}
