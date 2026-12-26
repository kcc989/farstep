---
title: Project context
description: Instructions, repositories and files that every thread in a project can use.
---

The **Context** tab beside the project chat holds what every thread starts with: instructions, repositories and files.

## Instructions

Instructions go into every prompt in the project. Write the rules that you would tell a new teammate:

```txt
Use pnpm, not npm.
Run `pnpm test` before you open a pull request.
Keep pull requests small. One change each.
```

If a message in a thread says something different, the message wins.

For rules that apply to all your work, use **Settings > Preferences**. You can also choose a response style there: Normal, Concise, Explanatory or Formal.

## Repositories

Every thread clones all the project's repositories. Threads that change code each work on a branch of their own. Add a repository from [GitHub](/connect/github/) or [another Git host](/connect/git-hosts/), or [store one in Farstep](/use/review/#code-stored-in-farstep).

## Files

Drop files or a whole folder on the tab, or write a note there. Agents can read and save files at any time. They cannot delete them.

**Pin** a text file to put it in every prompt. Pin short files that always matter, such as a style guide. A pinned file can be up to 100 KB, but a prompt has room for 48,000 characters of pinned files together. For a file that does not fit, the agent gets only its name and reads it when needed. Agents see the names of the other files and open them when they need them.

| Limit                    | Value             |
| ------------------------ | ----------------- |
| Size of one file         | 100 MB            |
| Storage for each project | 10 GB             |
| Size of a pinned file    | 100 KB            |
| Pinned files in a prompt | 48,000 characters |
