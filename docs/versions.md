# Versions that do not match

The Mac app updates itself. A deployment gets a new version when its owner updates it, and each
person has their own. So one of the two is often newer than the other, in either order, and both
must go on working.

## The rule for the contract

`packages/contract` changes only in ways that the other side survives:

- An RPC stays, and does not start to need more. A new field in a request is optional.
- What an answer always had, it keeps. What it starts to have is optional, or can be null.
- A new value or a new kind of entry is fine. An older app leaves it out.

CI compares the contract of a pull request with the one of `main` (`scripts/contract-check.ts`, in the
workflow Mac app contract). To run it: `bun scripts/contract-check.ts`.

## What happens when they do not fit

| Older          | What still fails                        | What the person sees                                                                                              |
| -------------- | --------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| The deployment | Calls that it does not know             | **The deployment is older** at the foot of the sidebar. Settings > General says what to do                        |
| The Mac app    | Entries of a kind that it does not know | **This app is older** in the same place. The app looks for its own newer build at once, and installs it by itself |
| A web page     | It is open since before an update       | **Reload to finish the update** in the same place                                                                 |

- Each answer to `/rpc` has the header `x-farstep-version`: the commit that runs. When it changes, a
  web page knows that it is the older one, and the Mac app forgets that something did not fit.
- The Mac app reads each answer with `decode` in `native/mac/src/rpc.rs`. It leaves an unknown thing
  out of its list and reads the rest. It keeps what it learns of each deployment in `src/version.rs`.
