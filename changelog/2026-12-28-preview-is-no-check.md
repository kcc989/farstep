Fixed: A change no longer says that its checks run when nothing tests it

While only its preview deploys, the change shows as ready for review, also in the Threads tab and the Inbox. The step says "Deploying preview". If you press Merge before the preview is there, the change merges after that.

A deploy that waits for an approval on GitHub says "Waits for approval", and the Inbox asks you for it. Failed tests beside such a deploy now go to the thread at once.
