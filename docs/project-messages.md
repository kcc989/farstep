# Messages between projects

The project chat of one project can write to the chat of another project of the same person: to ask what
it knows, pass on a decision or hand over work. The answer comes back to the chat that asked.

| Part                                      | Where                                                                                |
| ----------------------------------------- | ------------------------------------------------------------------------------------ |
| The tool `message_project` and its checks | `lib/PeerMessages.ts`, `messageProject` in `Api.ts`                                  |
| What each project keeps                   | `peer`, `allowPeer`, `peerSent`, `peerReceive` in `Project.ts`                       |
| The card                                  | `messageCard` in `lib/ApprovalCards.ts`, `ui/AskCard.ts`, `native/mac/src/ui/ask.rs` |
| Cards that something else answered        | `ofMessage` in `lib/Settled.ts`                                                      |
| The switch                                | Project settings > General, `projectMessages` in the contract                        |

## The owner's yes

A message that the owner asked for in clear words goes at once ("tell the shop project that the API moved").
Else the first message between two projects waits on a card that shows all of it.

- **Allow once** sends this message. The other project can send one answer within 24 hours with no card.
  A message takes that answer, and its place in the hour, before it goes (`claimPeer`), so two calls at the
  same moment never use the same one. A message that does not go gives both back.
- **Always allow** lets the two message each other from then on, in both directions. Both projects save
  this, and both must have it.
- **Deny** sends nothing.

The card comes also in Auto mode, and no rule in Controls can answer it (`ALWAYS_ASKED`).

The switch "Let this project and other projects message each other" is on by default. Off stops messages
in both directions and clears each "Always allow" of this project, also after it is on again. Cards that
such a choice answers close by themselves, in this project and in the others.

## Limits

- Only the project chat has the tool. A thread asks its project chat, and its role says so (`workerRole` in `lib/Routing.ts`).
- Shared projects and chats outside projects cannot send or get messages: people of a shared project
  could otherwise read a project that they may not open.
- A project sends 20 messages in an hour at most, each of 4000 characters at most. A longer one is
  refused and never cut, because the owner says yes to all of it.
- The same text to the same project within 10 minutes goes once.

## What the other agent reads

The message says which project it is from and that its agent wrote it. It is never the owner's yes to a
merge, a deploy, a permission or a setting ([trust-boundaries.md](trust-boundaries.md)). A message that
was sent stays in both chats when one of the projects is deleted.
