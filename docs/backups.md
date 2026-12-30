# Backups

The person who set a deployment up can back it up and restore it in **Settings > General > Backups**.
One file holds everything. It restores the same deployment, or another one in another Cloudflare
account. There is nothing to do in a terminal.

The code: `Backups.ts` (the job), `lib/BackupFile.ts` (the file), `lib/StorageCopy.ts` (the storage of an
object), `lib/GitCopy.ts` (Git), `lib/Reseal.ts` (secrets for another data key) and `contract/src/Backup.ts`.

## What is in it

| In the backup                                                                              | Not in it                                                      |
| ------------------------------------------------------------------------------------------ | -------------------------------------------------------------- |
| The storage of `Users`, and of each `Owner`, `Project`, `Thread`, `Credential`, `Pipeline` | Containers, and work in them that no agent pushed              |
| All files in the bucket `ProjectFiles`                                                     | The setup cache and saves of workspaces: they are made again   |
| All repositories in Artifacts: memory and stored code                                      | Code on GitHub or another Git host                             |
| The data key, so that the sealed secrets can be read on another deployment                 | The Cloudflare tokens and the sign-in for updates in the Vault |
| Sign-ins to model providers, network secrets, tokens of MCP servers                        | The backups themselves                                         |

The objects are found from the people: `Users` knows the spaces, each `Owner` its projects and
sign-ins, each `Project` its threads. An object that nothing points to is not in the backup.

The objects are read one after another while Farstep works, not all at one moment. So a thread that is
made during the backup can be missing.

**A new kind of data must go in here.** A new Durable Object needs a line in `objectOf` and `inside`, a
new bucket or namespace a phase. A value that is sealed with the data key needs nothing: `Reseal.ts`
finds each one in the storage.

## The file

One line of JSON (format, id, time, salt), then frames: a length, a nonce, and AES-GCM over packed
bytes. The key comes from the **recovery key** with HKDF. Each frame is bound to the first line, to its
number and to whether it is the last, so a frame that is changed, moved, left out or cut off is found.

- The recovery key has 52 letters and digits (256 random bits). Each deployment has one. It is sealed in the
  object `Backups`, so a deployment can open its own backups without a question.
- The first frame says the version that made it. A backup of a newer format, or with a kind of object that this
  version does not know, is refused before anything changes.

## A job

A backup or a restore runs in steps of a Durable Object callback, 25 seconds or 100 items each. The
place is saved after each step, so a deploy or a crash costs one step, and each step can run twice.
A step that fails runs again after 2, 10, 30 and 60 seconds. Then the job stops with a problem, and
the person decides.

Daily backups are off at first. The newest 7 are kept, and the newest 2 that were made before a restore.
Others stay until a person removes them.

## A restore

1. **Check.** The whole file is read and opened. Nothing has changed yet when it is refused.
2. **Before.** A backup of what is here now.
3. **Clear.** First all objects are listed, then they are removed. From here on the deployment is closed: the Api answers 503 with the header
   `x-farstep-restoring` to all calls except `/backup`, and to webhooks. Agents and containers stop, and the storage of
   each object is removed.
4. **Write.** The objects, then files and repositories. What the backup does not have is removed.
5. **People** last, in one transaction, which also opens the deployment again.

When it stops before the first object is removed, nothing has changed, and the deployment opens again. **Try
again** then starts at step 2, because people can have worked since. The Api also asks `Backups` at each call that
finds the deployment closed, and `Backups` opens it when no restore needs it closed (`keepsClosed`).

When it stops after that, the data is mixed. The page then has two ways out: **Try again**, or **Put back what
was here**, which restores the backup of step 2.

What is not simply put back:

- **Devices** that are signed in now stay signed in, for people that the backup has. A device that was
  signed out since the backup stays out. The same is true of outside agents. The addresses of the web app stay as they are now.
- **Sign-ins to providers** that still work here stay. Their tokens change with use, so those of the
  backup can be dead.
- **Agents do not go on by themselves.** A thread that worked is idle, and a message that waited is named in the chat. No merge,
  deploy or workflow goes on by itself. What an agent waited for (checks, a deploy, another thread, a reminder, a usage
  limit, a slow tool) is forgotten, and the chat says so. A deploy that still needs a person's merge is not.
- **Timers** are not in a backup. These start again, from the time of the restore: automations and their subscriptions to
  events of MCP servers, the reminders of people, lessons for the memory, the end of sign-ins, and auto-fix. Checks that failed
  and comments that were written before the restore start no agent.
- **On another deployment** automations are off, and so is auto-fix of threads with an open pull request, so that two copies do not do the same work, and the secrets are sealed again with the
  data key of that deployment.

## Who

Only the admin whose space is the first one, which is the person who claimed the deployment. A backup has the chats
and the sign-ins of all people, so another admin gets a 403. Agents have no tool for it.

## Not used: point-in-time recovery

Durable Objects can go back to a moment of the last 30 days. It works for each object alone, not for files or
repositories, and not in another account or after the deployment is removed. So it is no backup.

## Test it

`bun scripts/backup-check.ts` with `FARSTEP_API` and `FARSTEP_TOKEN` makes chats, files and memory, backs up,
changes them, restores, and looks at each. With `FARSTEP_TO`, the address of a second server with the same
token, it also restores there. It refuses all but a local server and a test deployment. `bun scripts/local-server.ts check` runs it, and so does
the check `backup` of a [test deployment](test-deployments.md), on real storage.
