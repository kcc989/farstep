Fixed: Checks and review comments from GitHub and GitLab are read right

A check that GitHub cancelled because a newer run took its place no longer counts as failed. On GitLab, a failed job of a merged results pipeline now shows also when another service reports on the commit. A thread no longer misses comments on lines that you wrote before you sent your review. A short fault at Cloudflare no longer ends a pipeline that still runs.
