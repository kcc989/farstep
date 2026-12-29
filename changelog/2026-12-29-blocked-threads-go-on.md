Fixed: A thread that gets stuck goes on by itself

When a command hangs or uses all the memory, Farstep ends it with all that it started, and the agent goes on from there. Before, a build that was left over could block each next message. A workspace that does not answer any more now restarts from its last save.
