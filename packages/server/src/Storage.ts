import * as Cloudflare from "@alchemy.run/cloudflare";

/**
 * Project storage: the bytes of every project's files, under `<projectId>/<path>`.
 * The Project Durable Object keeps the index (size, pin, time) and the quota.
 */
export const ProjectFiles = Cloudflare.R2.Bucket("ProjectFiles");

/**
 * Setup cache: what a setup script left on disk, under `<environmentId>/<key>/`
 * as numbered tar.gz parts and a manifest. A cache only: losing it means the
 * next container runs the setup script again. Reads stop after two days
 * (SETUP_CACHE_TTL_MS); this rule removes the bytes a day later.
 */
/**
 * Mac app releases: `latest.json` and one signed, notarized `<name>-mac-<build>.zip` per
 * build. CI (native-mac.yml) uploads them; the app reads them through `/mac/` to update itself.
 * Public at the bucket's r2.dev address, so people who deploy their own copy can install and
 * update the app too (their own bucket stays empty).
 */
export const MacReleases = Cloudflare.R2.Bucket("MacReleases", { publicAccess: true });

export const Snapshots = Cloudflare.R2.Bucket("Snapshots", {
  lifecycleRules: [
    {
      id: "expire-setup-cache",
      deleteObjectsTransition: { condition: { type: "Age", maxAge: 3 * 24 * 60 * 60 } },
      abortMultipartUploadsTransition: { condition: { type: "Age", maxAge: 24 * 60 * 60 } },
    },
  ],
});

/**
 * What pipelines leave between their steps (see ci/worker.ts): the workspace a
 * step ended with, for the steps after it and as the cache of the next
 * pipeline. A cache only. The CI SDK stops using one after a week; this rule
 * removes the bytes a day later.
 */
export const PipelineWorkspaces = Cloudflare.R2.Bucket("PipelineWorkspaces", {
  // Only a cache, so a deployment that is destroyed takes it along.
  forceDestroy: true,
  lifecycleRules: [
    {
      id: "expire-pipeline-workspaces",
      deleteObjectsTransition: { condition: { type: "Age", maxAge: 8 * 24 * 60 * 60 } },
      abortMultipartUploadsTransition: { condition: { type: "Age", maxAge: 24 * 60 * 60 } },
    },
  ],
});

/**
 * Backups of the whole deployment (Backups.ts), under `<id>/<part>`: files that only their recovery
 * key opens. A bucket of its own, so no agent and no token of a preview ever reads them.
 */
export const BackupFiles = Cloudflare.R2.Bucket("BackupFiles");
