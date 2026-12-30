---
title: Workflows
description: Let many agents work through the same steps, and run the same plan again.
---

A workflow is a plan that many agents work through in steps. An agent writes it as a small program, so each run follows the same plan. Use one for work with many equal parts, or when you want each result checked by another agent.

## Start one

Ask for it in the project chat or in a thread:

- "Use a workflow to check each route for a missing sign-in check, and let a second agent check each finding."
- "Run a workflow that compares these five libraries, one agent for each."

Farstep can also choose a workflow for large work by itself. Each agent uses your plan or key, as a thread does. For a first try, ask for a small part.

## Watch it

When a project has a workflow, its chat has a **Workflows** tab. An open run shows its steps and agents. Click an agent to read its chat. **Stop** ends the run and the agents that work for it.

Most agents only read the code and run commands. An agent that changes code gets a normal thread, with its own change for you to review.

The agent that started the workflow gets the result and tells you. When you start one yourself, the project chat gets it.

## Run it again

Press **Save** on a run, or ask your agent to save it. It is then under **Saved workflows**. Open it, give it an input if it needs one, and press **Run**.

If a run failed or you stopped it, **Continue** runs it again and keeps the results of the agents that were done.

To share a workflow with all who use a repository, ask your agent to commit it to `.farstep/workflows`. Farstep reads the files on the default branch. For a run each week or after an event, ask for an [automation](/use/automations/) that runs the workflow.

## Limits

A run starts at most 100 agents, and 6 of them work at the same time. A project runs three workflows at once. An agent that reads has three hours.
