import { grantOf, type TokenUse, tokenRequest } from "./cloudflare-tokens.ts";

/**
 * Puts Farstep's own Cloudflare tokens on its Vault Worker, straight from here to Cloudflare as
 * secrets. They are not written to a file, and Alchemy never sees them, so its state has no copy.
 * A later deploy leaves them in place, until the code wants other permissions: then it makes a
 * new token. Cloudflare shows only the names of secrets, so what a token may do is in the name of
 * a second secret, with the token's id: FARSTEP_DEPLOY_TOKEN_MADE_<permissions>_<id>.
 */

/** The secret of each token on the Vault Worker. Older copies have the same names in .env. */
export const SECRETS: Readonly<Record<TokenUse, string>> = {
  usage: "FARSTEP_USAGE_TOKEN",
  deploys: "FARSTEP_DEPLOY_TOKEN",
};

const MARK = "_MADE_";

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
  /** Null leaves the token as it is. */
  readonly wanted: Readonly<Record<TokenUse, boolean | null>>;
  /** Make new tokens, also when the permissions are right. */
  readonly renew?: boolean;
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

  const names = list.result.map((secret) => secret.name);

  const putSecret = (name: string, text: string) =>
    call(secrets, {
      method: "PUT",
      body: JSON.stringify({ name, text, type: "secret_text" }),
    });

  for (const use of USES) {
    const name = SECRETS[use];
    const has = names.includes(name);
    const marks = names.filter((item) => item.startsWith(`${name}${MARK}`));
    const old = place.old[use];
    const wanted = place.wanted[use];

    if (wanted === null) continue;

    if (!wanted) {
      const gone = has ? await call(`${secrets}/${name}`, { method: "DELETE" }) : null;

      if (gone !== null && !gone.success) {
        say(`Could not remove the token for ${use}: ${problem(gone)}`);
        continue;
      }

      for (const mark of marks) await call(`${secrets}/${mark}`, { method: "DELETE" });

      if (gone !== null || old !== "")
        say(`Removed the token for ${use}. Delete "${prefix} ${use}" on Cloudflare too.`);

      settled.push(use);
      continue;
    }

    const grant = `${name}${MARK}${grantOf(use)}_`;

    if (has && place.renew !== true && marks.some((mark) => mark.startsWith(grant))) {
      settled.push(use);
      continue;
    }

    if (!has && old !== "") {
      const moved = await putSecret(name, old);

      if (moved.success) {
        say(`Moved the token for ${use}.`);
        settled.push(use);
      } else say(`Could not store the token for ${use}: ${problem(moved)}`);

      continue;
    }

    const made = await call<{ readonly id?: string; readonly value?: string } | null>(
      `/accounts/${place.accountId}/tokens`,
      { method: "POST", body: JSON.stringify(tokenRequest(use, prefix, place.accountId)) },
    );

    const { id = "", value = "" } = (made.success ? made.result : null) ?? {};

    if (value === "") {
      say(`Could not make a token for ${use}: ${problem(made)}`);
      say(
        has
          ? "The token from before stays, but it may lack a permission that this version uses."
          : WITHOUT[use],
      );

      if (has) settled.push(use);

      continue;
    }

    const put = await putSecret(name, value);

    if (!put.success) {
      const gone = await call(`/accounts/${place.accountId}/tokens/${id}`, { method: "DELETE" });

      say(`Could not store the token for ${use}: ${problem(put)}`);

      if (!gone.success) say(`Delete the newest "${prefix} ${use}" on Cloudflare.`);

      if (!has) say(WITHOUT[use]);

      continue;
    }

    say(`Made ${has ? "a new" : "the"} token "${prefix} ${use}".`);
    settled.push(use);

    const marked = await putSecret(`${grant}${id}`, "made");

    if (!marked.success)
      say(`Could not note its permissions, so the next deploy makes one more: ${problem(marked)}`);

    // The token before this one is known by its id, so no other token can go by mistake.
    let left = has && marks.length === 0;

    for (const mark of marks) {
      const before = mark.slice(mark.lastIndexOf("_") + 1);

      const gone = await call(`/accounts/${place.accountId}/tokens/${before}`, {
        method: "DELETE",
      });

      if (!gone.success) left = true;

      await call(`${secrets}/${mark}`, { method: "DELETE" });
    }

    if (left) say(`Delete the older "${prefix} ${use}" on Cloudflare.`);
  }

  return settled;
};
