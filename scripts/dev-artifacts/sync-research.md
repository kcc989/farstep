# Offline sync research

## Summary

Use **CRDTs for text** and last-writer-wins for everything else. It keeps edits from two devices without a merge screen, and costs about 20% more storage than plain rows.

## Options

| Option                | Merges text | Storage | Effort |
| :-------------------- | :---------: | ------: | :----- |
| Last writer wins      |     No      |      1× | S      |
| Operational transform |     Yes     |    1.1× | L      |
| CRDT (Yjs)            |     Yes     |    1.2× | M      |

## Recommendation

1. Keep rows in Durable Objects as they are.
2. Store each document as a Yjs update log.
3. Compact the log once a day.

> Two devices that edit the same paragraph offline both keep their words.

### Risks

- [x] Yjs runs in Workers
- [ ] Log size on long documents
- [ ] Migration of existing notes

```ts
const doc = new Y.Doc();
doc.getText("body").insert(0, "Hello");
```

See the [Yjs docs](https://docs.yjs.dev) for the update format.
