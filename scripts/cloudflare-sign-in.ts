/**
 * The browser sign-in to Cloudflare, for `bun run setup`:
 *
 *   bun scripts/cloudflare-sign-in.ts <profile> <add|reconfigure> [cost] [deploys]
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

/**
 * What Farstep needs only when it makes tokens of its own (scripts/cloudflare-tokens.ts): the
 * right to make them, and what they hold, because a token gets no more than the sign-in has.
 */
const EXTRA_SCOPES = {
  cost: ["account_api_tokens:create", "account-analytics.read"],
  deploys: [
    "account_api_tokens:create",
    "workers-kv-storage.read",
    "workers-kv-storage.write",
    "d1.read",
    "d1.write",
    "queues.read",
    "queues.write",
    "workers-observability.read",
    "workers-observability.write",
    "workers-observability-telemetry.write",
  ],
} satisfies Record<string, ReadonlyArray<OAuthScopeId>>;

export type Extra = keyof typeof EXTRA_SCOPES;

const EXTRAS: ReadonlyArray<Extra> = ["cost", "deploys"];

export const scopesFor = (extras: ReadonlyArray<Extra>): ReadonlyArray<OAuthScopeId> => [
  ...new Set([...SCOPES, ...extras.flatMap((extra) => EXTRA_SCOPES[extra])]),
];

/** Alchemy's questions, by their text. A question it renames goes to the person again. */
const METHOD = "Cloudflare authentication method";
const SCOPE_SET = "Cloudflare OAuth scopes";
const SCOPE_LIST = "Select OAuth scopes";
const ACCOUNT = "Select a Cloudflare account";

const choice = <Value>(
  options: ReadonlyArray<{ readonly value: Value }>,
  wanted: string,
): Value | undefined => options.find((option) => String(option.value) === wanted)?.value;

/** Answers the questions above, and passes every other one on. */
export const withAnswers = (
  interaction: Interaction.Interaction["Service"],
  scopes: ReadonlyArray<OAuthScopeId>,
  accountId = "",
): Interaction.Interaction["Service"] => ({
  ...interaction,
  prompt: {
    ...interaction.prompt,
    select: (options) => {
      const wanted = new Map([
        [METHOD, "oauth"],
        [SCOPE_SET, "custom"],
        [ACCOUNT, accountId],
      ]).get(options.message);

      const answer = wanted === undefined ? undefined : choice(options.options, wanted);

      if (answer !== undefined) return Effect.succeed(answer);

      // Nobody can pick here, so the next run must bring the answer.
      if (options.message === ACCOUNT && !interaction.terminal.input)
        return interaction.output
          .error(
            [
              "This sign-in reaches several accounts. Run the command again with the one to use:",
              ...options.options.map(
                ({ value, label }) => `  CLOUDFLARE_ACCOUNT_ID=${String(value)}  (${label})`,
              ),
            ].join("\n"),
          )
          .pipe(Effect.andThen(interaction.prompt.select(options)));

      return interaction.prompt.select(options);
    },
    multiSelect: (options) => {
      if (options.message !== SCOPE_LIST) return interaction.prompt.multiSelect(options);

      const answers = scopes.flatMap((scope) => choice(options.options, scope) ?? []);

      return answers.length === scopes.length
        ? Effect.succeed(answers)
        : interaction.prompt.multiSelect(options);
    },
  },
});

const signIn = (
  profile: string,
  action: "add" | "reconfigure",
  scopes: ReadonlyArray<OAuthScopeId>,
) =>
  Alchemist.Profile.configure({ profile, provider: "Cloudflare", action }).pipe(
    Effect.provide(
      Layer.effect(
        Interaction.Interaction,
        Effect.map(Interaction.Interaction, (interaction) =>
          withAnswers(interaction, scopes, process.env["CLOUDFLARE_ACCOUNT_ID"]),
        ),
      ).pipe(Layer.provide(Interaction.layer())),
    ),
    Effect.provide(Alchemist.layer()),
    Effect.scoped,
  );

if (import.meta.main) {
  const [profile, action, ...rest] = process.argv.slice(2);

  if (profile === undefined || (action !== "add" && action !== "reconfigure"))
    throw new Error(
      "Usage: bun scripts/cloudflare-sign-in.ts <profile> <add|reconfigure> [cost] [deploys]",
    );

  await Effect.runPromise(
    signIn(profile, action, scopesFor(EXTRAS.filter((extra) => rest.includes(extra)))),
  ).catch((error: Error) => {
    console.error(`  ${error.message}`);
    process.exit(1);
  });
  process.exit(0);
}
