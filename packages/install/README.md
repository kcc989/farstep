# farstep

Install your own Farstep on your Cloudflare account.

```sh
npx farstep          # install (or bunx farstep)
npx farstep list     # the copies on this machine
npx farstep update   # move a copy to the newest version
npx farstep remove   # delete a copy and all its data
```

You need macOS or Linux, git, Docker, and a Cloudflare account on the Workers
Paid plan. The command gets everything else.

Each copy has a name, so you can run more than one in the same account. The code
and the settings of a copy are in `~/.farstep/copies/<name>`. Keep that folder:
`update` and `remove` need it.

| Option           | What it does                                               |
| ---------------- | ---------------------------------------------------------- |
| `--name <name>`  | The copy to install, update or remove (default: `farstep`) |
| `--ref <branch>` | Install a branch or tag in place of the newest version     |
| `--check`        | Run every check, but do not deploy                         |
| `--yes`          | Ask nothing. `remove` always asks                          |

Full guide: https://docs.farstep.dev/start/deploy/

License: Apache 2.0
