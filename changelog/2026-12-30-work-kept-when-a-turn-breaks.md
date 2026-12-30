Fixed: Work and messages stay when a turn breaks

- When the setup script fails, a restart of the workspace no longer drops commits that were not pushed.
- A commit hook that fails no longer keeps the last changes out of the pull request.
- When the agent's process stops before it read your message, the agent gets the message when it goes on.
- After you sign in again, the thread goes on. Before, it could ask for the sign-in again and again.
