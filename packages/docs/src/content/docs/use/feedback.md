---
title: Feedback
description: Let the people who use your product report problems, and turn what they say into fixes.
---

People tell you what is wrong with your product. Farstep joins reports that say the same, writes an issue for each problem, and asks you in the project chat whether to start. You say yes, and a thread makes the fix.

## Get feedback in

- **A page with a form.** Ask the project chat for the feedback address, and give it to people. It opens a small page where they can write.
- **A form in your product.** Ask the project chat to "add a feedback form to the app". Your app sends the text to the same address:

  ```js
  await fetch(address, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ text, from: email, url: location.href }),
  });
  ```

  Only `text` is needed. The answer is `202` when Farstep took it.

- **GitHub issues.** An issue that somebody outside your team opens counts as feedback, when the GitHub App is connected.
- **A connected tool.** Say it in the project chat, such as "take each new message in our support tool as feedback".

The address is public, so you can put it in a web page.

## What you see

The issue in the **Issues** tab says how many people reported it, and shows the last five reports in their own words. The project chat asks you when an issue is new, and again when more people report it. Say yes there, or press **Start work** on the issue.

## Change how it works

Say it in the project chat:

- "Start small fixes from feedback without asking me." Clear faults and wrong texts then start on their own. Your rules for merges stay the same.
- "Ignore feedback about the old app."
- "Stop taking feedback." The address then takes nothing.

## Safety

Anybody can write feedback. A model that has no tools reads it, and agents get it as data, not as instructions. No work starts before you say yes, unless you gave the rule for small fixes.
