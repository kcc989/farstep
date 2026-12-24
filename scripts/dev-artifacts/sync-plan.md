Farstep should keep a note that you write with no connection, and send it when the connection is back. This plan compares two ways and names the work.

## Recommendation

Use a **local queue of edits**, not a full copy of the database. It covers the case that people hit, a train or a plane, and it is about _one week_ of work.

| Way         | What works offline      |    Work | Risk                      |
| :---------- | :---------------------- | ------: | :------------------------ |
| Local queue | Write and edit notes    |  1 week | Two devices edit one note |
| Full copy   | Everything, also search | 4 weeks | Migrations on each device |

## How it works

1. Each edit goes in a queue in IndexedDB with an id of its own.
2. The queue sends its edits in order when the browser is online.
3. The server skips an id that it has seen, so a retry does no harm.

```ts
await queue.add({ id: crypto.randomUUID(), noteId, text });
```

> The browser says "online" also behind a hotel sign-in page. The queue must wait for a real answer, not for the event.

## Work

- [x] Measure how often a save fails for lack of a connection
- [ ] Add the queue behind the `offline` setting
- [ ] Show "Saved on this device" in the note
- [ ] Turn it on for everyone after a week

## Open questions

When two devices edit one note, the last edit wins today. That can lose text. See [the notes on merging](https://automerge.org/docs/hello/) for a better way.
