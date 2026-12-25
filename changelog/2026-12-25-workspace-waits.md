Fixed: Workspaces no longer stop while Claude waits for a long command

The workspace stopped 30 minutes after the last answer when the command used almost no processor. It
now stays up while Claude waits, for 6 hours at most. One command can run for 2 hours.
