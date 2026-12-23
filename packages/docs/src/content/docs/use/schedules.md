---
title: Scheduled tasks
description: Start a thread every day, every week or on your own schedule.
---

A scheduled task starts a new thread with the same prompt each time. Use one for a morning issue triage, a weekly dependency update or a nightly check.

1. Open **Project settings > Scheduled tasks** and press **New task**.
2. Write a title and a prompt. Each run starts fresh, so put everything the thread needs in the prompt.
3. Choose how often: every hour, day, weekday or week, or your own cron expression. Runs must be at least 15 minutes apart.
4. Check the time zone and the next runs, then press **Create task**.

An agent that makes a task for you uses your time zone. It is the zone of the device you used last, unless you set one in **Settings > Preferences**.

**Run now** tests the task at once. **Pause** keeps it without running it. If a run fails to start, the task shows why.

A cron expression has five fields: minute, hour, day, month and weekday. For example, `30 8 * * 1-5` runs at 8:30 on weekdays.

To start a thread when something happens in another service, use [MCP events](/connect/mcp/#start-a-thread-on-an-event) or [Linear](/connect/linear/).
