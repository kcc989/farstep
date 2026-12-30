Fixed: A failed check or deploy always counts

A failed check of a new commit is not lost any more, so its change does not merge by itself. Your agent
stops after three attempts at fixing the checks, also when some of them pass. Checks that you start by
hand do not clear a failed deploy, and a deploy with several steps shows as failed when one of them fails.
