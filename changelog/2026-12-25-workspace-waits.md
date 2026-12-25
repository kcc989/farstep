Fixed: Workspaces no longer stop while Claude waits for a long command

A command that Claude left in the background could be cut off a few minutes after its answer. The
workspace now stays up until the command ends, for 6 hours at most.
