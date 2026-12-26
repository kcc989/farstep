/**
 * How many threads agents may start with no person. Normal work should reach none of these: they
 * stop threads that start threads without end, which costs money while nobody looks.
 */

/** In an hour, by one thread's agent. */
const THREAD_LIMIT = 20;

/** In an hour, by all agents of a project together. */
const PROJECT_LIMIT = 60;

/** Threads in a row that each started the next one. A loop ends here, also a slow one. */
const DEPTH_LIMIT = 3;

export interface Starts {
  /** The project chat acts for the owner: only the project's limit holds it. */
  readonly fromChat: boolean;
  /** How many starts by a thread led to the thread that asks. 0: a person or the project chat. */
  readonly depth: number;
  /** Starts in the last hour, by this thread and by all of the project. */
  readonly own: number;
  readonly all: number;
}

/** Why an agent may not start a thread now. Null: it may. */
export const startProblem = ({ fromChat, depth, own, all }: Starts) => {
  if (!fromChat && depth >= DEPTH_LIMIT)
    return `${DEPTH_LIMIT} threads in a row started each other to get to this one, which is the limit. Do the work yourself, or name it in your report: the owner or the project chat can start it.`;

  if (!fromChat && own >= THREAD_LIMIT)
    return `this thread started ${THREAD_LIMIT} threads in the last hour, which is the limit. Do the work yourself, or ask the owner.`;

  return all >= PROJECT_LIMIT
    ? `the agents of this project started ${PROJECT_LIMIT} threads in the last hour, which is the limit. Do the work yourself, or ask the owner.`
    : null;
};
