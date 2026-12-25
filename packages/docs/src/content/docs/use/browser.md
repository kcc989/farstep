---
title: Browser
description: Watch the agent use a real browser, and take over when a site needs you.
---

An agent can open a browser in its workspace to test your app, take screenshots or use a website.

Agents show screenshots in the chat, for example of a page they built. The project chat shows them under the thread's report. Press a picture to open it, or to save it in the Mac app.

Choose **Open browser** in the **…** menu of a thread to watch. In a chat with no project, press the globe button. When the page needs you, for example to sign in or solve a check, press **Take over**. Click and type in the page as usual. The agent waits until you press **Hand back**.

In the Mac app you can watch and comment, but not take over.

## Comment on your app

Tell the agent what to change by pointing at it. The agent must have your app open in the browser.

1. Open the browser from the **…** menu of the thread, then press **Comment**.
2. Move the pointer over the page. An outline shows the part under it.
3. Click the part, and write what to change.
4. Comment on more parts if you want, then press **Send**.

The agent gets all comments in one message. For each one it knows which part you clicked, how the part looks and, in many development builds, which file it comes from. You do not have to take the browser over first. In the web app you can take it over to go to another page or to scroll, and then comment there.

Comments that you did not send wait on your device.

## Where it runs

The browser runs in the thread's container. It is not your own browser, so it has none of your tabs or sign-ins. It follows the network access of the project's [environment](/agents/environments/#network-access).

## Web search

Agents can also search the web and read pages without a browser. The thread shows each search and its sources. To turn this off, set **Search the web and read pages** to **Off** in [Agent controls](/agents/controls/).
