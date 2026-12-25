Fixed: Claude goes on by itself when a stop of its workspace cuts off a command

When Claude waits for a command in the background and the workspace stops, Claude now gets a message
about it, checks what was done and goes on. Before, it only noticed when you wrote. After three
times in a row, the thread asks you to send a message.
