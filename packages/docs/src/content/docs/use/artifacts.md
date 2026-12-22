---
title: Artifacts and cards
description: Pages that agents make for you, such as reports, dashboards and trackers, and cards in answers.
---

## Artifacts

An artifact is a web page that an agent makes: a report, a chart, a dashboard, a calculator or a prototype. Ask for one:

> Make a page that compares our three hosting options, with a chart of the monthly cost.

It opens in a panel beside the chat and has its own link in your deployment. Ask for a change and the agent saves a new version. You can look at earlier versions, see the code, or download the page.

**Artifacts can save data.** Ask for a tracker or a checklist, and what you enter is there on your next visit, on every device. Agents in the project can read and change the same data: "Add these six books to my reading list."

**Artifacts can use your tools.** A page can call tools from the project's [MCP connections](/connect/mcp/), for example to show live issues. The panel lists each tool the page can call, and the page asks you before it uses one. Choose **Allow once** or **Always for this page**.

**Artifacts can be a tab in the project.** Ask for something that you want to see all the time:

> I want to see what is left for the release. Put it in the side panel.

The page becomes a tab beside Threads, Issues and Context, on the web and in the Mac app. It can show the project's own threads, issues and checks, and it reads them again while it is open. The chat shows a card with **Undo**. On the web, the pin above a page also adds or removes its tab.

A page runs in a sandbox. It cannot read your session or your other pages.

## Documents

Research, a plan, a spec or notes come as a document: an artifact written in Markdown that reads like a page in a word processor, with headings, lists, tables, code and links. Agents write documents instead of opening a pull request, which is only for changes to code.

> Research how other apps sync offline edits and write up what you recommend.

- **Read** it in the panel, as a tab, or by its link, in light or dark.
- **Edit** the Markdown with **Edit**. Saving makes a new version, so the agent's version stays one step back. When an agent saved a newer version while you edited, your text is kept and you are asked to edit the newest one.
- **Comment** on any part with the speech bubble beside it. Comments wait until you choose **Send comments to the agent**: the thread that wrote the document gets them as one message, works on them and saves a new version. A comment on text that has since changed moves to the end, under "Comments on earlier text".
- **Copy** the Markdown, or **download** it as a `.md` file.

The Mac app shows documents too, to read; edit and comment in the web app.

A [shared chat link](/use/chats/#share-and-export) shows only an artifact's title.

| Limit                  | Value                                           |
| ---------------------- | ----------------------------------------------- |
| Artifacts in a project | 200                                             |
| Versions kept          | 50                                              |
| Size of a page         | 100,000 characters (a document too)             |
| Tabs in a project      | 5                                               |
| Saved values           | 1,000 for each artifact, 32,000 characters each |

## Cards

For a few common questions, the answer has a card above it:

- **Weather**: "Do I need an umbrella in Boston tomorrow?"
- **Scores**: "How did the Celtics do last night?" This covers the NFL, NBA, WNBA, MLB, NHL, MLS, NWSL, large college leagues and the main European football leagues.
- **Map**: "Show me coffee shops near Union Square."

The facts come from public sources, not from the model. A forecast or a live game updates while the chat is open.
