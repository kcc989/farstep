---
title: How Farstep works
description: What projects, threads, workspaces and environments are, and what happens to your work when something stops.
---

## The parts

| Name             | What it is                                                                                                                      |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| **Chat**         | One conversation with an agent, outside any project.                                                                            |
| **Project**      | A place for work on one goal or codebase. It holds instructions, repositories, files, memory, settings and threads.             |
| **Project chat** | The chat you use to give a project work. Its agent, the orchestrator, answers small questions and starts threads for the rest.  |
| **Thread**       | One piece of work. It has its own conversation, branch and workspace.                                                           |
| **Workspace**    | The files a thread works on, with a git checkout of the project's repositories.                                                 |
| **Container**    | The temporary machine that runs a workspace. It stops after at most 15 minutes with no use and starts again when you come back. |
| **Environment**  | The template for a project's containers: setup script, variables, network access and secrets.                                   |

## What happens to a message

1. You write in the project chat.
2. The orchestrator decides: answer it, send it to a thread that exists, or start a new thread. One message can go to several threads.
3. A thread gets a workspace, clones the repositories and works on its own branch.
4. The thread pushes its work after each turn, and opens a pull request when it has a change.
5. The thread stops with a report. The project chat reads the report, not the whole conversation, so its context stays small.

You can write to any thread directly. You do not have to go through the project chat.

## Thread states

| State                | Meaning                                                                                                |
| -------------------- | ------------------------------------------------------------------------------------------------------ |
| **Working**          | The agent is running.                                                                                  |
| **Waiting on you**   | It has a question, a tool to approve, or a sign-in to renew. The Threads tab calls this **Needs you**. |
| **Ready for review** | It has a change for you to look at.                                                                    |
| **Landing**          | You asked to merge, and Farstep is waiting for GitHub or doing the merge.                              |
| **Idle**             | It finished with nothing to review.                                                                    |
| **Resolved**         | You are done with it. You can open it again.                                                           |

## When something stops

Farstep keeps the conversation, the queue and the state of each thread on the server. A thread commits and pushes its work after each turn.

If a container stops in the middle of a task, the thread starts a new one, gets its files back and continues. The conversation shows "The workspace restarted, and the agent went on with its work."

If a turn fails, the thread says what happened and what you can do. Open **Details** for the technical text. Press **Try again** to give the same message to the agent again.

If a sign-in fails, the thread waits. It continues where it stopped after you sign in again.

## Where things are

Everything runs in your Cloudflare account: the app, the server, the containers, project files, memory and the code you store in Farstep. Model calls go to the provider you chose. For what each part can read, see [Security](/deploy/security/).
