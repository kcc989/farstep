Fixed: A thread that starts again knows which messages are yours

After a restart, a change of model, a fork or a rewind, the agent read scheduled tasks, check results
and other automatic messages as if you had written them. Now each one keeps its source. In a long
thread, your first request and your latest one stay ahead of automatic messages.
