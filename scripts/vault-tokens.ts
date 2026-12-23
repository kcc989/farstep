import { type TokenUse, tokenRequest } from "./cloudflare-tokens.ts";

/**
 * Puts Farstep's own Cloudflare tokens on its Vault Worker, straight from here to Cloudflare as
 * secrets. They are not written to a file, and Alchemy never sees them, so its state has no copy.
 * A later deploy leaves them in place.
 */

/** The secret of each token on the Vault Worker. Older copies have the same names in .env. */
export const SECRETS: Readonly<Record<TokenUse, string>> = {
  usage: "FARSTEP_USAGE_TOKEN",
  deploys: "FARSTEP_DEPLOY_TOKEN",
};

const USES: ReadonlyArray<TokenUse> = ["usage", "deploys"];

const WITHOUT: Readonly<Record<TokenUse, string>> = {
  usage: "To see the cost, connect Cloudflare on the Usage page.",
  deploys: "To deploy projects, connect Cloudflare in Settings > Tools.",
};

export interface Answer<T> {
  readonly success: boolean;
  readonly errors: ReadonlyArray<{ readonly code: number; readonly message: string }>;
  readonly result: T;
}

export interface Place {
  /** A call to Cloudflare's API with the sign-in of the setup. */
  readonly call: <T>(path: string, init?: RequestInit) => Promise<Answer<T>>;
  readonly accountId: string;
  /** The name of the Vault Worker. */
  readonly worker: string;
  readonly prefix: string;
  readonly wanted: Readonly<Record<TokenUse, boolean>>;
  /** Tokens that an older setup saved in .env, or empty. */
  readonly old: Readonly<Record<TokenUse, string>>;
  readonly say: (text: string) => void;
}

const problem = (answer: Answer<unknown>) =>
  answer.errors.map((error) => `${error.message} (${error.code})`).join("; ");

/** Gives the uses whose token no longer needs a line in .env. */
export const placeTokens = async (place: Place): Promise<ReadonlyArray<TokenUse>> => {
  const { call, say, prefix } = place;
  const secrets = `/accounts/${place.accountId}/workers/scripts/${place.worker}/secrets`;
  const list = await call<ReadonlyArray<{ readonly name: string }>>(secrets);

  if (!list.success) {
    say(`Could not read the secrets of ${place.worker}: ${problem(list)}`);

    return [];
  }

  const settled: Array<TokenUse> = [];

  for (const use of USES) {
    const name = SECRETS[use];
    const has = list.result.some((secret) => secret.name === name);
    const old = place.old[use];

    if (!place.wanted[use]) {
      const gone = has ? await call(`${secrets}/${name}`, { method: "DELETE" }) : null;

      if (gone !== null && !gone.success) {
        say(`Could not remove the token for ${use}: ${problem(gone)}`);
        continue;
      }

      if (gone !== null || old !== "")
        say(`Removed the token for ${use}. Delete "${prefix} ${use}" on Cloudflare too.`);

      settled.push(use);
      continue;
    }

    if (has) {
      settled.push(use);
      continue;
    }

    let value = old;

    if (value === "") {
      const made = await call<{ readonly value?: string }>(`/accounts/${place.accountId}/tokens`, {
        method: "POST",
        body: JSON.stringify(tokenRequest(use, prefix, place.accountId)),
      });

      value = made.success ? (made.result.value ?? "") : "";

      if (value === "") {
        say(`Could not make a token for ${use}: ${problem(made)}`);
        say(WITHOUT[use]);
        continue;
      }
    }

    const put = await call(secrets, {
      method: "PUT",
      body: JSON.stringify({ name, text: value, type: "secret_text" }),
    });

    if (put.success) {
      say(old === "" ? `Made the token "${prefix} ${use}".` : `Moved the token for ${use}.`);
      settled.push(use);
      continue;
    }

    say(`Could not store the token for ${use}: ${problem(put)}`);

    if (old === "") say(`Delete "${prefix} ${use}" on Cloudflare. ${WITHOUT[use]}`);
  }

  return settled;
};
