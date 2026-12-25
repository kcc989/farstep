import { hostMatches } from "@farstep/contract/Network";

/**
 * Who an address belongs to, in words for a person who decides about it. Only what the name
 * itself proves: a list of places where anyone can get an address, and of well-known owners.
 */

/** Anyone can get an address here, so the name does not say who is behind it. */
const RENTED: ReadonlyArray<readonly [who: string, ...patterns: ReadonlyArray<string>]> = [
  [
    "Microsoft's cloud",
    "*.windows.net",
    "*.azurewebsites.net",
    "*.azureedge.net",
    "*.azurefd.net",
    "*.cloudapp.azure.com",
    "*.azurestaticapps.net",
    "*.azurecontainerapps.io",
  ],
  ["Amazon's cloud", "*.amazonaws.com", "*.cloudfront.net", "*.on.aws", "*.amplifyapp.com"],
  [
    "Google's cloud",
    "storage.googleapis.com",
    "*.storage.googleapis.com",
    "firebasestorage.googleapis.com",
    "*.run.app",
    "*.cloudfunctions.net",
    "*.appspot.com",
    "*.web.app",
    "*.firebaseapp.com",
  ],
  [
    "Cloudflare",
    "*.workers.dev",
    "*.pages.dev",
    "*.r2.dev",
    "*.r2.cloudflarestorage.com",
    "*.trycloudflare.com",
  ],
  ["GitHub Pages", "*.github.io"],
  ["GitLab Pages", "*.gitlab.io"],
  ["Vercel", "*.vercel.app"],
  ["Netlify", "*.netlify.app"],
  ["Heroku", "*.herokuapp.com"],
  ["Fly.io", "*.fly.dev"],
  ["Render", "*.onrender.com"],
  ["Railway", "*.railway.app"],
  ["Supabase", "*.supabase.co"],
  ["DigitalOcean", "*.digitaloceanspaces.com", "*.ondigitalocean.app"],
  ["ngrok", "*.ngrok.io", "*.ngrok.app", "*.ngrok-free.app"],
];

const OWNED: ReadonlyArray<readonly [who: string, ...domains: ReadonlyArray<string>]> = [
  ["GitHub", "github.com", "githubusercontent.com", "githubassets.com"],
  ["Google", "google.com", "googleapis.com", "gstatic.com"],
  ["Microsoft", "microsoft.com", "visualstudio.com"],
  ["Apple", "apple.com"],
  ["Amazon", "amazon.com"],
  ["Cloudflare", "cloudflare.com"],
  ["OpenAI", "openai.com"],
  ["Anthropic", "anthropic.com"],
  ["Hugging Face", "huggingface.co", "hf.co"],
  ["Stripe", "stripe.com"],
  ["Slack", "slack.com"],
  ["Linear", "linear.app"],
  ["Notion", "notion.com"],
  ["Figma", "figma.com"],
  ["Wikipedia", "wikipedia.org"],
];

/** A sentence or two about the owner of a host. */
export const ownerOf = (host: string): string => {
  const rented = RENTED.find(([, ...patterns]) => patterns.some((item) => hostMatches(host, item)));

  if (rented !== undefined)
    return `Space that someone rents at ${rented[0]}. Anyone can get such an address, so its name does not prove whose it is.`;

  const owned = OWNED.find(([, ...domains]) =>
    domains.some((domain) => hostMatches(host, domain) || hostMatches(host, `*.${domain}`)),
  );

  return owned === undefined
    ? "Farstep does not know who this belongs to."
    : `Belongs to ${owned[0]}.`;
};
