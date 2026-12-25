Better: The Verifier waits less and repeats less

It starts from a workspace that has the project's code and packages, and leaves tests that the project's own checks run to those checks. When a newer commit comes, it stops the check of the old one and goes on with the new one.
