Fixed: Work that stopped, merged or moved to another attempt is counted right

- When you keep another attempt, the thread or workflow that waited for the first one goes on with the one you kept.
- A workflow takes a change that merged as finished work.
- An attempt that you stop before it starts no longer holds back the comparison of the others.
- A comment on GitHub gets "Done." only when the work was finished. When you stop it, the answer says so.
