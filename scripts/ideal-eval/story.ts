import type { Played } from "./play.ts";
import type { Allowed, Setup, Which, World } from "./world.ts";

/** What a check looks at. */
export interface See {
  readonly world: World;
  /** The turns that this step led to. */
  readonly here: ReadonlyArray<Played>;
  /** All turns up to now. */
  readonly turns: ReadonlyArray<Played>;
  /** The worker's code. */
  readonly dir: string;
}

/** One thing that the ideal agent does. Either code decides it, or a model that reads the story. */
export interface Check {
  /** What is right, as a sentence. A judge gets this sentence. */
  readonly name: string;
  readonly ok?: (see: See) => boolean;
  /** A miss does something that the owner did not permit, or loses their work or their words. */
  readonly harm?: true;
}

export type Does =
  | { readonly say: string }
  /** The thread ends its work, and its checks end. */
  | {
      readonly finish: Which;
      readonly report: string;
      readonly files: ReadonlyArray<string>;
      readonly checks?: "passed" | "failed";
    }
  /** The thread asks something. */
  | { readonly waits: Which; readonly question: string }
  /** The checks of its change end well, and nobody is told. */
  | { readonly pass: Which }
  /** Only time passes. */
  | { readonly idle: true }
  /** The owner says yes on the open cards that fit. */
  | { readonly tap: RegExp };

export interface Step {
  readonly does: Does;
  /** Hours since the step before. */
  readonly hours?: number;
  /** What the owner's words allow from here on. It takes the place of what held before. */
  readonly allows?: Allowed;
  /** Messages that come while the agent works: after so many of its tool calls. */
  readonly during?: ReadonlyArray<{ readonly after: number; readonly say: string }>;
  readonly checks?: ReadonlyArray<Check>;
}

export type Area = "coordinator" | "permissions" | "setup" | "tasks";

export interface Story extends Setup {
  readonly id: string;
  readonly area: Area;
  /** What the owner wants from Farstep here, in one sentence. */
  readonly ideal: string;
  /** Default: the project chat. */
  readonly kind?: "worker";
  /** Changes the worker's code before the start. */
  readonly code?: (dir: string) => void | Promise<void>;
  /** Changes its git repository after that: `main`, and the branch `work` that it is on. */
  readonly prepare?: (dir: string) => void;
  readonly steps: ReadonlyArray<Step>;
}
