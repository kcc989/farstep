# Feedback

What people outside say about a project's product becomes issues, and an issue becomes a fix that the
owner only says yes to.

| Step                                       | Where                                                            |
| ------------------------------------------ | ---------------------------------------------------------------- |
| It comes in, and is kept                   | `lib/Feedback.ts` (`receive`, `add`), `feedbackPage` in `Api.ts` |
| Each item is an event, `feedback.received` | `Project.emit`                                                   |
| A model sorts all that is new              | the automation `preset-feedback`, `Feedback.sort`                |
| The project chat asks the owner            | `askText`, as a turn that the automation starts                  |
| Yes: a thread, its checks, merge, deploy   | as for each other issue                                          |

## Where it comes from

- **The address** `/feedback/{projectId}/{key}`. A browser gets a page with a form and no script. An app
  posts JSON from any origin. The address is public, because a page shows it: the key only names the
  form. At most 100 items an hour, 5,000 characters each. The hidden field `website` stops simple robots.
- **GitHub**: an issue that somebody outside the team opens, from the App's webhook.
- **Any other event**: an automation with `feedback: true` takes its event as feedback and starts no
  agent. So a message in a connected support tool counts too.

With the automation off, nothing is taken and the address answers 404.

## The sorting

One call of a small model, with **no tools**, for up to 20 items. It can only answer in one form: which
items belong to which open issue, a new issue's title and text, whether the fix is small, and what asks
for nothing. An answer that loses an item or names an issue that is not there is not used. When no model
answers or a limit is reached, the items wait and the job runs again after 30 minutes.

The prompt of the automation is what the owner wants of the sorting. The fixed rules are in `SYSTEM`.

An issue keeps how many said it and the last five in their own words (`Issue.feedback`). The owner is
asked when an issue is new, and again when 3, 10 or 30 people said it and nobody works on it.

## Words from strangers

- They reach a model with tools only through `issue_read`, in a block that says what they are. The turn
  that asks the owner gets the titles that the small model wrote.
- In that turn the project chat cannot start a thread or give one work (`starterOf`, by the chain of the
  turn). The owner's answer is another turn.
- An issue from feedback has `from: outside`, so an automation on `issue.opened` does not start on it
  unless it names `from`.
- With the target `thread`, the owner's own rule, an issue that the model calls small starts with no
  question. Its change still needs what each merge needs.
