---
title: Review and merge
description: Read an agent's diff, comment on lines, let it fix CI, and merge.
---

A thread that changes code ends with a pull request on GitHub, or a change request if the code is [stored in Farstep](#code-stored-in-farstep).

A thread can change more than one repository of its project. It then has one change for each, on a branch with the same name. You read and review each one by itself. **Merge all** merges them in the order of the project's repositories, and stops at the first one that does not merge.

## See the whole change

Open the tab **Pull requests** of the thread, or **Change request** for code that is stored in Farstep. The card at the top says if the change is ready or what stops it, and has **Merge**, the checks and the reviews. A check that runs shows for how long. Below the card are the description, the commits and the changed files. Press **Review changes** or a file to open the diff.

## Read the diff

Press **Review changes** in the thread, or ⌘\\. The diff opens beside the conversation.

Choose **Last turn** to see only what changed since your last message. It also shows work in progress, before the thread has a change.

When the thread opened several pull requests, choose one from the list above the diff. The merged and closed ones are there too. Comments on one of those go to the agent as new work.

Click a line to comment on it. Comments wait in the pane until you press **Send review**, and then the agent gets them as one message and works on them. A review holds up to 100 comments. Farstep sends them to the agent only. It does not post them to GitHub. The eye above the diff hides all comments, also those of the review agents, and shows them again.

With nothing to say, merge from the same pane. The button is there when the change is ready and you have no comment that waits.

## Review agents

A review agent reads each new commit of a thread's change and lists what is wrong. It cannot change code. The ones that read are off at first. Ask for one in the project chat, such as "turn on the security review". There are three: **Code review**, **Slop** (code that does not need to be there) and **Security**. You can also describe one of your own, such as "review each change in packages/web for accessibility". **Project settings > General** lists the ones that are on, with a button to turn each one off. With one of them on, **Run a review** on a change's card starts it at once.

While a review runs, the button of the change over the thread's message box says **In review**. To watch the review, open the agent's tab at the top of the thread.

The thread of a review agent is read only: you see each step and the result. **Stop** ends the review, **Run again** checks the newest commit, and **Message the main thread** opens the thread that can change the work.

Your agent starts a missing review itself and does not ask you to. With no review agent on, it does not wait for a review or ask you for one.

When a review ends, its result is on the change's card, on the tab **Pull requests** of the thread. Each agent has one line there, with the commit that it checked, how long the run took and what its container cost. While a run goes on, its time counts up there. Press it to read all that the agent found. Serious findings and scenarios that failed are on show at once. Below the line are the agent's earlier runs on the same change. In the chat, the button of the change over the message box says so when a problem is open. Press it to open the tab.

A thread that opened several pull requests shows all of them on that tab. The ones that were merged or closed before are at the end, each with its own runs.

The review agents have one tab, with the name of the agent, or **Reviews** when there are several. A list there picks the agent. The tab shows one run at a time, the newest one first. The list of runs names each run with its pull request, its commit and its result. Choose another one there, or press a run on the tab **Pull requests**.

The findings are on the change's card and on their lines in the diff. Press one to read it, then **Ask for a fix** or **Dismiss**.

Findings marked **High** go back to the thread by themselves. The thread fixes them or says why they are wrong, and the same reviewer looks again. After 3 rounds the thread waits for you. To only read the findings, tell the project chat, such as "do not fix what the security review finds".

An agent cannot merge a change with an open high finding. You still can.

A review agent uses the model of the project's threads. In the project chat you can ask for another model, or for "a model from another vendor": the first model in **Settings > Models** that is not from the vendor of the model that wrote the change. This can use a paid key. If your sign-ins have no such model, the agent uses the model of the project's threads.

Put rules for all review agents, such as what to ignore, in a file named `REVIEW.md` on the default branch.

### Agents as files

An agent can also be a file in your repository. Put it in `.farstep/agents/`, or ask in the project chat, such as "add an agent that uses each changed page with only the keyboard". A thread then writes the file, and you merge it like other code.

```md
---
name: Keyboard check
paths: [web/**]
tools: [read, shell]
model: another-vendor
minutes: 10
on-failure: send-to-author
---

Start the app. Use each page that this change touches with only the keyboard.
A control that you cannot reach or press is a finding of high severity.
```

| Key          | Values                                             | Without it                                       |
| ------------ | -------------------------------------------------- | ------------------------------------------------ |
| `name`       | The name on the change's card                      | The name of the file                             |
| `paths`      | Only changes with a file that fits                 | Every change                                     |
| `tools`      | `read`, `shell`                                    | `read`                                           |
| `model`      | The name of a model, `project` or `another-vendor` | `project`: that of your threads                  |
| `minutes`    | 1 to 30                                            | 5 with a shell or `result: proof`, else no limit |
| `result`     | `findings`, `proof`                                | `findings`                                       |
| `on-failure` | `send-to-author`, `wait-for-owner`                 | `send-to-author`                                 |

- The agent looks at each new commit of a thread's change. A change does not merge by itself before the agent has finished and has no open high finding.
- With `shell`, it can start and use your app, with a browser. It gets the same setup and variables as the Verifier, and no secrets. It cannot push or merge.
- With `result: proof`, the agent works like the Verifier: it starts your app, plays scenarios, and shows each one as passed, failed or not run. A failed scenario holds the merge. If your merge rule needs proof, the Verifier and each such agent must pass. If you turned the Verifier off, your own agents give the proof.
- `model` works with each of your sign-ins. If none has that model, the agent uses the one of the project's threads.
- Farstep reads the files from the default branch only, so a change cannot loosen its own check. A new file works about a minute after its merge, also for changes that are open.
- If a file has a mistake, changes do not merge by themselves until you correct it. **Project settings > General** shows the mistake.
- **Project settings > General** lists each file, with a button to turn its agent off. A repository can have 8.

### Test an agent on past bugs

You can measure how many of your project's own past bugs a review agent finds, and let Farstep suggest better rules for it. Ask in the project chat, such as "test the code review on our past bugs and improve it". The agent can be off.

1. A thread looks in your git history for changes that caused a bug that was fixed later, and for changes with no known bug. It saves them as the test set. This uses your model like any other thread.
2. You get a card before a test starts. It shows the number of reviews, the cost that Farstep expects, and a limit from $1 to $100. Nothing runs without your yes.
3. The review agent reads each old change as it was, up to 3 times. The step line in the thread shows how many reviews ended and what they cost until now. Press **Stop** to end the test.
4. The thread tells you which bugs the agent found, which it missed, and how much it says about changes with no known bug.
5. The thread can write new rules and test them on the same changes. This is a new card, with its own cost. If the new rules find more, you get a card with the rules, the numbers for before and after, and whether the difference can be chance. The agent changes only with your yes.

- A bug counts as found when more than half of the reviews of its change report it as **High**.
- The limit counts the model and the workspaces of the reviews. Farstep starts no new review when the limit is near, and stops the reviews that run when it is reached. Some models tell their cost only at the end of a review, so a test can go a little over. The small model that compares the findings with the bugs is not in this number.
- With 20 or more bugs in the set, Farstep keeps about a third of them apart. The thread sees only the total for these. This shows if a rule also finds bugs that it was not written for.
- A few changes show only large differences. The same rules also give other results each time.
- Agents with `shell` and the Verifier cannot be tested in this way. For an agent that is a file, the thread changes the file, and you merge it.

### Principles

Agents and reviewers also follow `PRODUCT.md`, `DESIGN.md` and `SECURITY.md`, at the root of the repository or in `docs/`: who the product is for, how it looks and behaves, and what must stay safe. Your repository does not need them.

After a few merged changes, Farstep offers once in the project chat to draft them. An agent reads your code, writes only what it can show, opens a change, and asks you what it cannot know. You can also ask for it in the project chat at any time, for example "draft our PRODUCT.md".

Reviews and checks use your model, so they add to your usage. They cover changes made by threads, not pull requests that other people open.

**On the pull request**, each review agent writes its result in one comment and changes it after new commits. In a public repository, the comment says how many scenarios failed but not which ones, and it has no findings, because they can tell of a weakness. The details are on the change's card in Farstep. To stop the comments, set **Change GitHub** to ask or off in [controls](/agents/controls/).

## Explanations

When a thread finishes a large change (500 lines or more in at least 4 files, without tests and generated files), it makes an interactive page that explains it: a picture of the parts, a walk through what happens, the choices and what they cost. Press **Open the explanation** on the change's card or in the review pane. The page opens beside the chat, where you can ask questions about the change.

The agent that made the change writes the page and copies the code from the commit. It checks the copied code, but its words can be wrong: compare them with the code beside them.

- For a smaller change, press **Explain this change** on its card. This asks the thread for an artifact that explains it.
- After new commits, the card says that the page is about an older commit. Press **Update** to ask for a new one.
- To get an artifact about a part of your code, ask for it in a chat.

The page uses the same model as the thread. If you do not want these pages, say so in the instructions of the project.

## Check that a change works

The **Verifier** checks that a change works. It is a separate agent. When the change needs it, it starts your app at the exact commit, uses it like a person would, tries to break what changed, and shows what passed, what failed and what it could not run, with screenshots or output.

It is on for every project and runs on each change. It does not run when a change touches only documents or tests. Press **Check that it works** on a change's card to run it anyway. To turn it off, say so in the project chat. The button then goes away too, and **Project settings > General** has a button to turn it on again.

**You do not have to set it up.** The verifier finds out how to build and start your project, and keeps notes for the next check. To read or change them, ask in the project chat, such as "to run the app, use `bun dev`". What you say there stays as it is. After its first good check it also asks if it may save the notes as a skill named `verify`, so that every agent can run your project. If you have a skill with that name in `.claude/skills/`, the verifier follows it.

**The verifier decides how much to check.** It reads each change first and takes the smallest check that would show a fault. The agent that made the change has no say in it.

- It only reads the change, when a run would show nothing more. The card says **Change read, app not run**.
- It runs one test, one command or one request, when that shows all that can go wrong. The card says, for example, **2 passed, app not run**.
- It runs the app for all other changes. The card says, for example, **4 passed**.

Open the verifier's line on the card to see what it ran, what it did not run, and why. To run the app too, press **Check that it works** there. When only documents, tests or settings of tools are different, nothing runs.

If your merge rule needs proof from the verifier, it always runs the app.

A check has 5 minutes. Then the verifier gives the result that it has, and says what it did not get to. If it gives no result, Farstep stops it 2 minutes later.

When something fails, the thread hears it at once and starts to fix it, also while the verifier still checks the rest. The card then says, for example, **1 failed, still checking**.

If three checks in a row can run nothing, the verifier stops and asks for your help. Say in the project chat what it needs.

A failed scenario goes back to the thread by itself, for up to 3 rounds, also while the thread waits for something else from you. An agent cannot merge while a scenario fails. You still can.

**After a new commit**, Farstep looks at all that is new since the last check, from the thread and from the default branch:

- If only documents or tests are new, the result stays and nothing runs again. The result says which commit was checked.
- If newer work from the default branch came in, the verifier reads it. It checks again only when that work can affect your change.
- If the thread changed something that runs, the verifier checks what failed before and what the new part can affect. If the app does not run for the new part, the card says, for example, **4 passed, app not run again**. The rest keeps its result, marked "Not played again".

To check everything again, open the verifier's line on the card and press **Check again**.

**To say what must always work**, add Markdown files to `.farstep/acceptance/` on the default branch. Each `##` heading is one scenario:

```md
## Export a list

Open a list with 12 rows and press Export. A CSV file downloads, with one line for each row.
```

The verifier plays them each time it runs the app. In a smaller check, it plays only those that the change adds. If there are more than 8, it plays those that the change can affect, and says how many it left out and why. A change cannot weaken them, because they are read from the default branch. With no files there, the verifier writes scenarios from the task. When one is worth keeping, press **Keep as an acceptance check** and the thread adds it to your repository.

The verifier gets your setup script and environment variables, but no secrets. It cannot push or merge. If the change has a [preview](/connect/cloudflare/#previews), the verifier can use it, with your test keys. If your app needs a key and there is no preview, the result is **Not run**.

## Let it fix the pull request

Each thread looks at its open pull requests every 2 minutes. It starts a turn when CI fails on the newest commit, or when someone leaves a review comment. To stop this for one thread, turn off **Auto-fix** on the pull request card.

Only comments from people with a role in the repository, and from apps installed there, start a turn. On a public repository, a comment from anyone else does nothing.

After 3 tries in a row with no green CI, it stops and waits for you.

## Merge

Press **Merge**, or type `/land`.

While a review runs, the button says **Merge when verified**. The change then merges by itself when the review finds no serious problem and the checks pass. To merge without the review, open the small menu beside the button and pick **Merge now**.

The change merges at once when its checks passed, else as soon as they pass. It does not wait for other changes, and newer work on the default branch does not start its checks again. Only when it cannot merge without that work, Farstep brings the change up to date and runs its checks again. If the default branch fails after a merge, you can press **Revert**. To have each change tested with the newest work first, turn on "Require branches to be up to date before merging" on GitHub.

Changes that merge by a rule go one at a time. Each is brought up to date and checked again first. Changes that you allow for a time merge as soon as their reviews and checks pass.

If there is a conflict or a check fails, the thread fixes it and the change goes on. The button of the change over the message box says how the merge goes. Press it to see the change's card, which says what the merge waits for. Press **Take out of the queue** there to stop it. The change stays out until you ask for its merge again or it has new commits. If the merge was on its way already, Farstep tells you.

After **Merge now**, `/land` or a yes in a chat, the change does not wait for a review that still runs. To wait for it, say so: "merge it when the Verifier passes". If a review finds a serious problem before the merge, the thread fixes that first. When the change merges, a Verifier that still runs stops. An agent that reads the change goes on, and if it finds a serious problem, the project chat tells you. If the code changes substantially after your yes, Farstep asks you again and says what is different. If something stops the merge, the project chat tells you what it is.

If you see on the card that a check failed or a review found a problem, **Merge** still works: the change goes in at once, as it is. If GitHub or [another Git host](/connect/git-hosts/) refuses a merge, the thread tells you why, and you can press **Merge** again.

**Merge** in the inbox and on a row of the **Threads** panel always waits for the checks. The panel also shows what the queue does with a change. After a merge, the **Pull requests** tab of the thread shows who or what allowed it, and if the checks passed after it.

**The merge method** says how changes go in: as one commit, with a merge commit, or by a rebase. To change it, say so in the project chat, such as "merge with a merge commit from now on". At first it follows each repository. On GitHub, that is squash when the repository allows it, else a method that it does allow. In Farstep, it is one commit.

### Let finished changes merge by themselves

At first, you say yes to each merge. To change that, tell the project chat. There is no setting for it.

**For a time**, write for example "you are free to merge for the next 6 hours", for at most 24 hours. It ends by itself. To end it sooner, or to know until when it holds, say so in the project chat.

**From now on**, write for example "merge finished changes by yourself". A change then merges with no question when its thread reports that it is done, its checks pass and its review has no open high finding. It still asks you when:

- it has no checks,
- it changes more lines than the limit, which is 1,000 at first,
- you asked for proof that it works, and the verifier has not passed it,
- it changes a file that always asks. At first these are migrations, sign-in code, CI files, the review rules and the [principles](#principles).

You can change each of these in the same way, also for one repository: "ask me about everything in billing/", "changes up to 200 lines are fine". While changes merge by themselves, **Project settings > General** says what holds, and **Ask me each time** ends it.

Only a person can allow this. Farstep looks for your own words in the chat. If they are not clear, you get a card to confirm.

### When a merge breaks the default branch

If the checks or the deploy fail after a merge, other merges with no question wait. For a change that merged by itself, a thread finds the cause and reverts the change. For a merge that you made, press **Revert the merge** in the inbox, or **Revert** in the Threads panel, or **Go on without a revert**.

## Code stored in Farstep

A project's code can live in your deployment, with no GitHub account. Farstep keeps it as a git repository in Cloudflare Artifacts.

**To make one**, choose **In Farstep** in the New project window. For a project that exists, open the **Context** tab, press **+** beside Repositories and choose **Store in Farstep**. You can import a public `https` git address.

**Each thread works in its own copy.** Nothing an agent does reaches the project's repository until you merge. The thread brings in newer work from the default branch by itself when it can.

**To use it on your machine**, open **Project settings > General**, find the repository and press **Clone**. The command holds a token that reads and pushes for one hour, so do not share it.

| Limit                | Value                    |
| -------------------- | ------------------------ |
| Size of a repository | 1 GB                     |
| Size of a file       | 32 MiB                   |
| Size of a push       | 64 MiB                   |
| Import               | Public `https` addresses |

Farstep can also run [checks and deploys](/agents/checks/) for this code. There is no file browser for stored repositories in the app yet.
