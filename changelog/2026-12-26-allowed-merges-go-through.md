Fixed: Merges that you allow for a time go through

A change no longer leaves the merge queue with a false message that your time ended. It merges as soon as its reviews and checks passed, and does not run all checks again first when it can merge without. A finished change whose thread is resolved can merge too: before, it asked for your yes and then did not merge. "Merge it" also works while your time runs for a thread that did not report its work as done.
