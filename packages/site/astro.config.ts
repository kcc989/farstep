import { defineConfig } from "astro/config";

/** The address the site is served at, for the canonical link and the share picture. */
const domain = (process.env["FARSTEP_SITE_DOMAIN"] ?? "").trim();

export default defineConfig({ site: `https://${domain === "" ? "farstep.dev" : domain}` });
