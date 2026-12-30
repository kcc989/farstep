---
title: Skills and plugins
description: Teach agents how you do a task, with skills, slash commands, subagents, hooks and plugins.
---

Farstep reads the same `.claude` files as Claude Code, for every provider. If you have skills already, you can use them here.

| Type              | What it is                                                                    |
| ----------------- | ----------------------------------------------------------------------------- |
| **Skill**         | Instructions and files for one kind of task. The agent loads it when it fits. |
| **Slash command** | A prompt that you run with `/name`.                                           |
| **Subagent**      | A helper with its own instructions and tools.                                 |
| **Hook**          | A shell command that runs on an event, such as before each tool call.         |
| **Plugin**        | A bundle of these, from a marketplace repository.                             |

For every project and chat, set them on **Plugins** in the sidebar. For one project, open **Project settings > Plugins**. If both have a skill with the same name, the project's own wins.

## Add a skill

Press **New skill**. Give it a name, say when to use it, and write the instructions. The agent decides from the "when to use it" text, so be specific:

```md
---
name: release-notes
description: Use when someone asks for release notes or a changelog entry.
---

Read the merged pull requests since the last tag.
Group them under Added, Changed and Fixed.
Write one line for each, in the user's words. Leave out internal changes.
```

You can also upload a `.zip` that has a `SKILL.md`, or add the skill's own files. Agents can write skills too: "Save how you did this as a skill."

To run a skill yourself, type `/` and its name. To stop the agent from using one by itself, add `disable-model-invocation: true` to its header.

## Changes by agents

Agents improve this setup as they learn how you work. When you correct the same thing twice, or ask for the same task again, an agent can save it as a skill, a command or a rule.

- You see each change as a card in the chat, with the reason, the changed lines and **Undo**.
- An agent can also add buttons over the message box of the project chat, for work that you start again and again. A press sends the button's message.
- A change waits until you press **Apply**. The agent goes on with its task meanwhile. Only the removal of a button takes effect at once.
- Agents cannot change what they are allowed to do, your keys, the people in a project or spending limits.

**Plugins > Changes by agents** lists all of them.

## Slash commands and subagents

These are Markdown files in the project's storage. Add them in the **Context** tab, under **Files**:

- `.claude/commands/<name>.md` for a slash command
- `.claude/agents/<name>.md` for a subagent

Threads that work on code have subagents from the start, so you need no file for them. On ChatGPT, OpenRouter and Anthropic API these are `Explore`, which searches and changes nothing, and `general-purpose`, which has all tools of the thread. A file with the same name takes the place of a built-in one. Subagents use the model of the thread and count as its usage.

## Hooks

Press **Edit settings.json** and write hooks in Claude Code's format. This one refuses a push to `main`:

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash",
        "hooks": [
          {
            "type": "command",
            "command": "jq -r .tool_input.command | grep -q 'push origin main' && { echo 'Push to a branch.' >&2; exit 2; } || exit 0"
          }
        ]
      }
    ]
  }
}
```

Exit code 2 blocks the call, and the agent reads the message. Threads on Claude run every hook event. ChatGPT, OpenRouter and Anthropic API threads run `PreToolUse`, `PostToolUse`, `UserPromptSubmit`, `Stop` and `SessionStart`. Hooks need a workspace, so they run in a project's threads and not in plain chats.

## Plugins

Press **Add plugin**. Write the plugin as `name@marketplace`, and give the marketplace's repository as `owner/repo` or a git address. Claude threads install it before their first turn. Other providers do not use plugins.
