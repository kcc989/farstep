Fixed: The Mac app sends a message again when the server has a short fault

Before, it stopped at the first error of the server and said only "The message could not be sent." Now it tries up to three times, and then it says why.
