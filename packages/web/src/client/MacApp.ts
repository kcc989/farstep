import * as Session from "./Session.ts";

/**
 * The link that adds this deployment to the Mac app: the Api's own URL, the
 * web app's address, the owner token and, when saved on this device, the Access service token. The
 * app asks before it saves them.
 */
export const connectLink = () => {
  const params = new URLSearchParams();
  const api = new URL(Session.sandboxUrl(), globalThis.location.href).href.replace(/\/$/, "");

  params.set("api", api);
  params.set("web", globalThis.location.origin);
  params.set("token", Session.token() ?? "");

  const access = Session.accessHeaders();
  const id = access["cf-access-client-id"];
  const secret = access["cf-access-client-secret"];

  if (id !== undefined && secret !== undefined) {
    params.set("accessId", id);
    params.set("accessSecret", secret);
  }

  return `farstep://connect?${params.toString()}`;
};
