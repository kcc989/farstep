import type { DirectoryBackup } from "@cloudflare/sandbox";
import type { WorkflowEntrypoint, WorkflowEvent, WorkflowStep } from "cloudflare:workers";

/**
 * The parts of `@cloudflare/ci` 0.2.0 that the Ci Worker uses, copied from its
 * source. Check them again when the version changes.
 */

export interface RunnerOptions {
  name: string;
  command: string;
  cwd?: string;
  env?: Record<string, string>;
  cache?: { inputs: Array<string> };
  config?: {
    timeout?: number;
    retries?: { limit: number; delay: number; backoff?: "constant" | "linear" | "exponential" };
    snapshotRetentionSeconds?: number;
  };
}

export interface CiRunnerResult {
  exitCode: number;
  snapshot: DirectoryBackup;
  runner(options: RunnerOptions): Promise<CiRunnerResult>;
}

export interface CiContext {
  runner(options: RunnerOptions): Promise<CiRunnerResult>;
}

/** `Data` is what the provider keeps with a run. */
export interface CiParams<Data> {
  provider: string;
  providerData: Data;
  event: { type: "push" };
  owner: string;
  repo: string;
  sha: string;
  trigger: "push";
  ref: string;
  branch: string;
}

export interface SourceControlSource {
  owner: string;
  repo: string;
  sha: string;
  providerData: unknown;
}

export interface StepOutcome {
  cacheHit: boolean;
  command: string;
  durationMs: number;
  logs: { stdout: string; stderr: string };
  error?: string;
}

export interface SourceControlProvider {
  receiveEvent(event: { body: string; headers: Headers }): Promise<null>;
  getSourceCheckout(
    source: SourceControlSource,
  ): Promise<{ kind: "git"; remote: string; token: string; sha: string }>;
  listTreeBlobs(
    source: SourceControlSource,
    paths: Array<string>,
  ): Promise<Array<{ path: string; sha: string }> | null>;
  getStepCredentialEnv(source: SourceControlSource): Promise<Record<string, string>>;
  startStepNotification(input: {
    source: SourceControlSource;
    instanceId: string;
    label: string;
    command: string;
  }): Promise<{
    succeed(outcome: StepOutcome): Promise<void>;
    fail(outcome: StepOutcome): Promise<void>;
  } | null>;
}

interface SourceIdentity {
  provider: string;
  owner: string;
  repo: string;
}

export interface SourceControlAdapter<Bindings> {
  readonly id: string;
  readonly repository: { owner?: string; repo?: string };
  create(env: Bindings): SourceControlProvider;
  accepts(source: SourceIdentity): boolean;
  assertSource(source: SourceIdentity): void;
}

export function cloudflareArtifacts(): {
  create(env: { ARTIFACTS: Artifacts }): Pick<SourceControlProvider, "listTreeBlobs">;
};

export abstract class CIWorkflow<Bindings, Data> extends WorkflowEntrypoint<
  Bindings,
  CiParams<Data>
> {
  override run(
    event: WorkflowEvent<CiParams<Data>>,
    step: WorkflowStep,
  ): Promise<{ conclusion: "success" }>;
  protected abstract pipeline(
    event: WorkflowEvent<CiParams<Data>>,
    step: WorkflowStep,
    ci: CiContext,
  ): Promise<void>;
}
