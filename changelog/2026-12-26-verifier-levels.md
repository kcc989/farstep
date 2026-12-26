Better: The Verifier takes less time

It checks each change once. Before, it first tried a short plan and then did its usual check. For a small
change to colors, spacing or words, it reads the change and looks at the pictures, and does not start the
app. A check has 5 minutes, and then gives the result that it has. After a new commit, it checks only what
the new work can affect, also work from the default branch. When nothing that runs is new, it keeps the result.
When something fails, the thread hears it at once, and the card shows it while the other checks go on.
