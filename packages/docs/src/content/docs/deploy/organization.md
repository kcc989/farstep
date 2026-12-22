---
title: Organization keys
description: Add the API keys that shared projects run on, see what each person costs, and set a monthly limit.
---

[Shared projects](/use/sharing/) run on keys that belong to your organization. Admins manage them in **Settings > Organization**.

## Add a key

Press **Add key** and paste an Anthropic or OpenRouter API key. Farstep checks it, and all shared projects can use it.

Only API keys work here. A Claude, ChatGPT or Google plan is for one person, and those companies do not let others use it.

Nobody can read a key after you add it. People's own projects never use these keys.

## See the cost

The page shows what shared projects cost this month, by the person who asked for the work. Work that starts by itself, such as a scheduled task, has its own line. [Run history](/deploy/usage/#run-history) shows who started each run.

The cost comes from the providers' usage reports. Small calls, such as chat titles and the check if a message is for Farstep, are not included.

## Set a monthly limit

One limit applies to all shared projects together. Threads show a notice at 75% and 90%. At the limit, shared projects stop until the next month (UTC) or until an admin raises the limit. Then write in a thread to continue its work.

A turn that already runs can go a little over the limit. For a hard stop, also set a limit at the provider.
