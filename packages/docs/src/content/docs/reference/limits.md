---
title: Limits
description: Sizes, counts and times that Farstep sets.
---

| Item                                | Limit                                               |
| ----------------------------------- | --------------------------------------------------- |
| **Messages**                        |                                                     |
| Files on one message                | 10 files, 30 MB each                                |
| Preferences text                    | 4,000 characters                                    |
| Comments in one review              | 100                                                 |
| **Projects**                        |                                                     |
| Project storage                     | 10 GB, with files up to 100 MB                      |
| Pinned text file                    | 100 KB                                              |
| Pinned files in a prompt            | 48,000 characters together                          |
| Time between runs of a schedule     | 15 minutes or more                                  |
| Runs of an automation by events     | 20 in 24 hours; you can change it, up to 100        |
| Runs by events in a project         | 20 an hour                                          |
| Agents in one workflow              | 100, with 6 at the same time                        |
| Workflows that run at the same time | 3 in a project                                      |
| Run history                         | 2,000 runs for each project                         |
| Threads that work at the same time  | 10 in a project; tell the project chat to change it |
| **Agents that use Farstep's tools** |                                                     |
| Threads that one thread starts      | 5 in 15 minutes                                     |
| Threads that all agents start       | 60 an hour in a project                             |
| Messages from one thread to others  | 6 an hour                                           |
| Issues that one thread creates      | 20 an hour                                          |
| Times a thread wakes itself         | 20, until you write in it again                     |
| Automations that agents create      | 10 in a project; a schedule once an hour at most    |
| **Memory**                          |                                                     |
| Files in each memory                | 100, up to 16,000 characters each                   |
| **Artifacts**                       |                                                     |
| Artifacts in a project              | 200, with 50 versions each                          |
| Size of an artifact                 | 100,000 characters                                  |
| **Environments**                    |                                                     |
| Setup script, to be cached          | 5 minutes and 4 GB                                  |
| Life of the setup cache             | 2 days                                              |
| **Code stored in Farstep**          |                                                     |
| Repository                          | 1 GB                                                |
| One file                            | 32 MiB                                              |
| One push                            | 64 MiB                                              |
| **Checks**                          |                                                     |
| One step                            | 15 minutes by default, 30 at most                   |
| One pipeline                        | 60 minutes and 40 steps                             |
| **Sign-in**                         |                                                     |
| Invite link                         | 7 days, one use                                     |
| Email sign-in link                  | 15 minutes                                          |

Your model provider and [Cloudflare](https://developers.cloudflare.com/workers/platform/limits/) have limits of their own.
