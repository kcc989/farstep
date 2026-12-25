/**
 * Merged changes of this repository with a fault that nobody saw then and that a later change
 * corrected. All were written by Claude. `commit` is the merged change; its first parent is the
 * default branch before it. The tasks say what was wanted, and give no hint of the fault.
 */
export interface Case {
  /** The pull request. */
  readonly id: string;
  readonly commit: string;
  readonly title: string;
  readonly task: string;
  /** The known faults, for the person who reads the findings, and the change that corrected them. */
  readonly faults: ReadonlyArray<string>;
}

export const CASES: ReadonlyArray<Case> = [
  {
    id: "122",
    commit: "838885651f89299f625353f9f835f5398c1737f8",
    title: "Control threads from the project chat",
    task: "The project chat can start threads and send messages to them, but it cannot control them. Let it stop, resolve, reopen and rename a worker thread, with the same effect as the buttons in a thread, and let it pick the model and effort of a thread that it starts by name. Also, a message that an agent sends to a resolved thread is accepted now but never runs. It must run.",
    faults: [
      "A message from one worker thread to another resolved one still never runs: only messages of the project chat reopen the thread (#124).",
      "Stop with a message that waits starts the next turn at once, but the chat hears only that the thread is stopped (#273).",
    ],
  },
  {
    id: "256",
    commit: "cd0a30ee1e9c2826a65bac785334f382df7b90d4",
    title: "Say what each request and inbox item asks of the person",
    task: "Requests to change the environment show raw JSON, and inbox buttons such as Review, Read it and Open do not say what they do. Say in plain words what an approval is for and why the agent wants it. Each inbox item must say what it asks, and its button must do what it says, also when the thread is open beside the list already.",
    faults: [
      "For a thread with several changes, the inbox button does nothing when the thread is open beside the list already (#279).",
    ],
  },
  {
    id: "233",
    commit: "c31330070dfcb8312524eddd9e658d3bae5e9500",
    title: "One place for updates, with a changelog in plain words",
    task: "The Mac app has two update buttons, and What is new is a raw list of commits. Make one place for updates of the app and the deployment, in Settings > General. Show a changelog in plain words of what a person notices, from one small file for each change. A person must not be bothered with updates that change nothing for them.",
    faults: [
      "An update is offered, also in the sidebar, when the new commits have no changelog entry, so nothing that a person notices (#244).",
      "Restart in the Mac app installs the build that was downloaded earlier, not the newest, so it asks again after the restart (#244).",
    ],
  },
  {
    id: "232",
    commit: "b27cc629c56e10999f0f3a0305090e4d88fb9d84",
    title: "Let the project chat speak first, and merge on the owner's words",
    task: "Work stands still until the owner asks. When a thread finishes, fails, waits for the owner or its change merges, the project chat must get a turn, take the next step that the owner already asked for, and say in one or two sentences what needs them. It must not repeat itself. Also let a clear request of the owner in the chat, such as merge it when it passes, count as the yes for that merge.",
    faults: [
      "The chat hears of a merge only from Farstep's own queue, not of one on GitHub, so a step to do after the merge never starts (#274).",
      "The queue can report the same merge twice, and the chat then gets a second turn for it (#274).",
      "With the merge rule 'ask', a goal waits for merges and the chat says nothing about its finished changes (#263).",
    ],
  },
  {
    id: "105",
    commit: "09d32a4f2bb4994224135f9f0fbcce5ca6b3f27d",
    title: "Start each turn of the project chat in a new model context",
    task: "The project chat fills its context. Start each of its turns in a new model context, with the recent conversation put before the message. The model must know from that text who said what. Give the other threads a budget for compaction that depends on the model, and show a notice when an agent compacted by itself.",
    faults: [
      "The rebuilt conversation gives wrong or no speakers: words that the project chat passed on, reports and messages between threads can read as the owner's or the agent's own (#266).",
      "Tool results in the rebuilt text are cut to their first 500 characters, so the verdict at the end is lost (#267).",
    ],
  },
  {
    id: "206",
    commit: "5f3faeb5496b9686c402e1912c0d60a7d0dcc189",
    title: "Make agents as fast and cheap as native Claude Code",
    task: "Farstep's agents need more time and tokens than native Claude Code for the same work. Load fewer tools at the start for each kind of agent, and let tool search find the rest. End the turn with the agent's report, so that no extra model call follows. After the turn, follow the checks of the pull request without the agent, and wake it only when one fails. Other ways to end a turn, such as a project's own hooks, must work as before.",
    faults: [
      "The hook ends the turn at the first report, before Claude Code judges a /goal, so a goal stops after one step (#263).",
      "The checks of a pull request are followed only after a report 'done', not after 'blocked', so a failed check wakes nobody (#283).",
    ],
  },
  {
    id: "121",
    commit: "bc8eca522a21e64aad6572834770976578aff9ac",
    title: "Mac app: sign in to several deployments and switch between them",
    task: "Let the Mac app be signed in to several deployments and switch between them. Each one has its own token, drafts, cache and messages, and nothing of one may show in another. A person can rename a deployment and sign out of one. After a sign-out, nothing of that deployment may stay on the screen.",
    faults: [
      "Sign-out of the last deployment clears only the state of the Settings window: the page under it, a thread beside it and the drafts keep the old projects and messages (#183).",
    ],
  },
  {
    id: "67",
    commit: "7b5afaed9e61bf357b37892750879960a743b9d0",
    title: "Issues and open changes in the project chat",
    task: "Add a tab Issues to the project chat, in the web app and the Mac app. It lists the changes to review and the project's issues, each with a title and a description that people and agents write in Markdown. A person can make, edit, close, reopen and delete an issue, and start a thread that works on it. When that thread's change merges, the issue closes.",
    faults: ["The description of an issue shows its raw Markdown in one paragraph (#153)."],
  },
  {
    id: "180",
    commit: "1083463bd6cf8b30c4049812d78246df02cf297f",
    title: "Ready-made routines, and an offer to draft the principles files",
    task: "List ready-made upkeep routines in Project settings > Automations that a person turns on in one press. Show only those that the project's code can use. Also offer once, after a few merged changes, to draft the files PRODUCT.md, DESIGN.md and SECURITY.md that the repository does not have. A person can start the draft from Project settings > General too.",
    faults: [
      "Project settings offer to draft the principles files also when the repository has some or all of them (#236).",
    ],
  },
  {
    id: "286",
    commit: "e6b934b40c23ab433651b0f895d251855543bb6b",
    title: "Check long commands whole, and stop asking the owner about them",
    task: "Auto mode asks the owner about each call over 24,000 characters, because it is too long to check. The owner cannot do anything useful with that question. Check long calls whole. Give a call that is still too long back to the agent. The owner gets the question only when no check answers, and must then be able to see what they allow.",
    faults: [
      "The approval card shows only the first 4,000 characters of a command, while a call of up to 120,000 can now come to the owner (#290).",
    ],
  },
];
