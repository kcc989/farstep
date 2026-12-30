---
title: Usage and cost
description: See what is left on each plan, what each thread cost, and what Cloudflare bills.
---

## Usage

**Settings > Usage**, also in the menu under your name, shows two things:

- **What is left on each plan**, such as Claude's 5-hour and weekly limits, or the balance of an API key.
- **Tokens and cost for the last 30 days**, by day, model, project and thread.

For a subscription, the cost is what the same calls would cost on the API. It is not what you pay. Some providers report no cost, and those runs show none.

The ring below a message box shows how much of the weekly limit is used, on the plan that the chat runs on. It turns red from 90%. Press it to see the plan's other limits, the chat's context and its cost. An API key has no weekly limit: the ring then shows the limit of the key, or how full the context is.

## Run history

**Usage > Run history** lists every finished turn: what started it, how long it ran, which tools it used and what it cost. Use it to find out why something ran, or which automation costs the most. Each project keeps its newest 2,000 runs.

A run also shows what its container cost on Cloudflare, with the processor time that it used. **Usage** and the ring below a message box show it for the whole thread, with the time that the container waited between turns. It is an estimate at Cloudflare's list prices, before the amounts that your plan includes.

## Look inside a session

To see why an answer was slow, expensive or wrong, open the session of its chat. In a thread, press the three dots at the top and then **Inspect session**. In any chat, press the ring below the message box and then **What fills it**. The tab **Session** has three parts:

- **Context** shows how full the model's context is, and what fills it: messages, tools, instructions and files. A line under the title says if the agent counted the parts or if Farstep estimated them.
- **Model calls** has each request to the model, by run, with its time and tokens. Press a call to see its model, its cost and what came from the cache.
- **Prompt** is the text that Farstep gives the agent, by section.

Not each provider reports each number. A Claude plan has no cost for one call, and Antigravity has no times. The page then says **Not reported**. Claude Code and Antigravity also have a prompt of their own, which Farstep does not get.

Farstep keeps the calls of the newest 30 runs of each chat. Everyone who can open the chat can see its session. A shared link does not show it.

## What Cloudflare bills

Farstep needs the Workers Paid plan, which costs $5 a month. Above the plan's allowance you pay for what you use. The largest part is usually container time while threads work. Storage and requests are smaller. With light use by one person, the bill stays near the base price.

### See the cost in Farstep

An admin can see what this Farstep's own resources cost, under **Usage > Cloudflare**. `npx farstep` asks if you want this. If you answer yes, it makes a token in your account that can only read usage.

If the page asks for a token:

1. Select **Create a token on Cloudflare**. The form opens with one permission, **Account Analytics: Read**. The token can read usage numbers, and nothing else.
2. Pick the account Farstep runs in, and create the token.
3. Paste it in Farstep, and select **Connect**.

The table shows the month so far, in UTC: what Farstep used, what the whole account used, what the plan includes, and the cost. Farstep reads the numbers again when they are more than an hour old. **Check now** reads them at once.

**Also in this account** lists what else costs money there, the most expensive first: other Workers, buckets and containers, by their names in Cloudflare. Farstep only shows them and changes nothing there.

- **Usage is measured.** The numbers come from Cloudflare. Farstep finds its own resources by name, so other apps and other copies of Farstep on the account are not counted.
- **Cost is an estimate.** The included amounts belong to the whole account. Farstep works out what the account pays above them at list prices, and takes the part that matches its own usage. Cloudflare bills some products in whole units and starts your month on its own day, so the invoice can differ.
- **Not counted:** the $5 plan, model calls (Workers AI), Browser Run, logs, email, Workflows storage, and the Workers that agents' programs start. Cloudflare does not say which app used most of these.

For the exact bill of the account, open **Billing > Billable Usage** in the Cloudflare dashboard.

### Prices

See Cloudflare's prices for [Workers](https://developers.cloudflare.com/workers/platform/pricing/), [Containers](https://developers.cloudflare.com/containers/pricing/), [R2](https://developers.cloudflare.com/r2/pricing/) and [Artifacts](https://developers.cloudflare.com/artifacts/platform/pricing/).
