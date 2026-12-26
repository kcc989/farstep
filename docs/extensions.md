# Extensions

An extension is another repository on GitHub whose agents and code run in a project. It has the same files
as the project's own, so there is one format: agents in `.farstep/agents/*.md`
([review-agents.md](review-agents.md)) and actions on events in `.farstep/ci.ts` ([checks.md](checks.md)).

| Step                                      | Where                                                    |
| ----------------------------------------- | -------------------------------------------------------- |
| An agent asks for it, or for a newer one  | `extension_install` in `lib/OwnerTools.ts`               |
| Its files are read at one commit          | `Thread.extensionFiles`, `locate` in `lib/Extensions.ts` |
| What is wrong with it stops here          | `look` in `lib/Extensions.ts`                            |
| The owner reads what it brings, says yes  | `extensionCard` in `lib/ApprovalCards.ts`                |
| The project keeps the files of the commit | `extension:<source>` in the project's storage            |
| They run as the project's own files do    | `lib/AgentFiles.ts`, `lib/EventActions.ts`               |
| It goes, with its agents and checks       | `extension_remove`, `refresh` in `lib/EventActions.ts`   |

## What the owner can rely on

- **The commit is what the yes is for.** The project keeps the text that was shown, and never reads the
  repository again. A newer commit is another question, with a link to what changed.
- **Always a card for an install.** Words in the chat are not enough, because the owner has to see what comes
  in. Clear words are enough to remove one.
- **The card names all that runs**: each agent and if it runs commands, each action with its events, and the
  hosts that they can reach. Code has no network. The commands of an agent have the network of the
  project's environment.
- **It only gets stricter.** An extension can hold a merge and never lets one through. Its proof counts beside
  the Verifier's, as that of an agent in a file does.
- **A private repository** must be in the project. A token of the environment can reach more than the
  owner gave to the project.
- An extension with a file that cannot be used is not installed at all.

## All repositories

An automation or agent from an extension has no `repository`, and an automation has `extension`. It hears of all
repositories, and of events about none (`e.repository` is then empty). `originOf` names the file that an
automation is from. The names of its actions and checks get the extension's name, because two files can
have an action `size`.

## Limits

10 extensions, and in each 10 agent files and 20 actions. Only github.com. An extension brings no screens, no
skills, no secrets and no hosts: the owner adds those as for any other work. There is no list of extensions to
choose from.
