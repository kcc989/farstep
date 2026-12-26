Fixed: A change that you take out of the merge queue stays out

Before, a new merge rule or a permission to merge for a time could put it back, and sometimes the queue did
that by itself. If the merge was on its way already, Farstep now tells you. A merge without a question also
stops when a review finds a serious problem in the meantime.
