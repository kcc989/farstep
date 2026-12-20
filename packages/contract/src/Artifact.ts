import * as Schema from "effect/Schema";
import { ProjectId, ThreadId } from "./Ids.ts";

/**
 * Artifacts: self-contained HTML pages that agents make and update. Each one
 * belongs to a project, keeps every version, opens in a sandboxed panel beside
 * the chat, and has its own link.
 */

/** The agent's own name for an artifact, unique in its project: lowercase, digits and "-". */
export const ArtifactId = Schema.String.pipe(Schema.brand("ArtifactId"));

export type ArtifactId = typeof ArtifactId.Type;

export const isArtifactId = (value: string) => /^[a-z0-9][a-z0-9-]{0,63}$/.test(value);

/** The most characters one version may hold. Durable Object values stay under 128 KiB. */
export const ARTIFACT_HTML_LIMIT = 100_000;

/** The most artifacts one project may hold. */
export const ARTIFACT_COUNT_LIMIT = 200;

/** The most versions kept per artifact; the oldest go first. */
export const ARTIFACT_VERSION_LIMIT = 50;

export const ArtifactSummary = Schema.Struct({
  id: ArtifactId,
  projectId: ProjectId,
  title: Schema.String,
  /** The latest version number, from 1. */
  version: Schema.Number,
  /** The thread that wrote the latest version. */
  threadId: ThreadId,
  createdAt: Schema.Number,
  updatedAt: Schema.Number,
});

export type ArtifactSummary = typeof ArtifactSummary.Type;

export const ArtifactVersion = Schema.Struct({
  artifactId: ArtifactId,
  version: Schema.Number,
  title: Schema.String,
  html: Schema.String,
  threadId: ThreadId,
  at: Schema.Number,
});

export type ArtifactVersion = typeof ArtifactVersion.Type;

/** One version with the artifact it belongs to, for the viewer. */
export const ArtifactView = Schema.Struct({
  summary: ArtifactSummary,
  current: ArtifactVersion,
  /** Version numbers still stored, oldest first. */
  versions: Schema.Array(Schema.Number),
});

export type ArtifactView = typeof ArtifactView.Type;

/**
 * What an artifact page may do inside its sandboxed frame: run its own scripts
 * and styles, load scripts, styles, fonts and images over HTTPS, and nothing
 * else. No fetch, no forms, no frames. The frame also has an opaque origin, so
 * the page never sees the app's storage or token.
 */
export const ARTIFACT_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'unsafe-eval' https:",
  "style-src 'unsafe-inline' https:",
  "img-src data: blob: https:",
  "font-src data: https:",
  "media-src data: blob:",
  "connect-src 'none'",
  "form-action 'none'",
  "frame-src 'none'",
].join("; ");

/** The frame flags. Never add allow-same-origin: with allow-scripts it lifts the sandbox. */
export const ARTIFACT_SANDBOX = "allow-scripts allow-modals allow-downloads";

/**
 * The page as the frame loads it: the policy first, so no page markup can run
 * before it, then a canvas color that follows the page's own color scheme, so
 * a light-only page stays readable in dark mode. The page's styles win.
 */
export const sandboxDocument = (html: string) =>
  `<!DOCTYPE html><meta http-equiv="Content-Security-Policy" content="${ARTIFACT_CSP}"><style>html{background-color:Canvas;color:CanvasText}</style>${html.replace(/^\s*<!doctype html>/i, "")}`;
