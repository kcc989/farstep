import { ARTIFACTS_HOST, ARTIFACTS_SERVER } from "./Artifacts.ts";

/**
 * How an agent makes the page that explains a change: a skill that it reads with `page_guide`
 * when it needs it, so it works the same in every harness and costs nothing in other turns.
 * The page is a normal artifact. Its `explains` line tells Farstep which commit it is about.
 */

/** Compares each piece of code on the saved page with git. It runs in the checkout. */
const CHECK = `curl -s http://${ARTIFACTS_HOST}/<id> | python3 -c '
import sys, re, html, subprocess
page, bad, seen = sys.stdin.read(), 0, 0
for head, body in re.findall(r"<pre([^>]*data-file[^>]*)>(.*?)</pre>", page, re.S):
    at = dict(re.findall(r"data-(\\w+)=\\"([^\\"]*)\\"", head))
    rev = at.get("rev", "HEAD")
    got = html.unescape(re.sub(r"<[^>]+>", "", body)).strip("\\n").split("\\n")
    file = subprocess.run(["git", "show", rev + ":" + at["file"]], capture_output=True, text=True).stdout.split("\\n")
    start = int(at["from"]) - 1
    want = file[start:start + len(got)]
    seen += 1
    if [x.strip() for x in got] != [x.strip() for x in want]:
        bad += 1
        print("Wrong:", at["file"], at["from"], "git has:", *want, sep="\\n")
print(seen, "pieces of code,", bad, "wrong")'`;

/** What `page_guide` says about a page that explains code, after how to build any page. */
export const EXPLAIN_GUIDE = `# A page that explains a change
The page lets the owner understand a change, or a part of the code, without its diff. The reader owns the project, did not read the code, and decides on it.

Before you write:
- Commit first. Read the whole diff against the default branch, also when you made the change: you remember what you meant, and the diff says what is there. For code that you did not write, follow the main case through the files from its start to its end.
- Pick what a person has to know. A page that shows everything explains nothing.

What the page has, in this order:
1. A title, and 2 to 4 short sentences: what the change does, and what is different for the people who use it. Then a quiet line with the repository, the short commit and the size of the change.
2. How it works: a picture of 3 to 9 parts, as buttons with arrows between them, each marked New, Changed or Not changed. Take in a part that did not change when the others need it. Above it, 1 to 3 walks: the main case, then a case that goes another way, such as a failure. Back and Next go through a walk one step at a time; each step lights its part and shows one or two sentences with the code that does it. A click on a part says what it is for, with its code.
3. What is different: up to 4 pairs of before and now, each opening to its code.
4. Choices and what they cost: up to 4 that a person could have made another way, each with its gain and its cost. A cost is something that the code shows: more work, a limit, a case that is not handled.
5. What to look at before the merge: up to 3 places, and why.
Leave out a part that has nothing to say, and 3 and 5 when the page is about code with no change.

How to write it:
- Use plain words and short sentences, and explain the behavior before the files. Leave out tests, formatting and small edits. Put names from the code in <code>, and only names that are there.
- Say only what the code shows, and show that code beside it. Do not praise the change, and do not say that it is safe, fast, simple or complete. Name its weak places as they are, also in your own work.
- Give a reason for a choice only when it is in the task, a commit message or a decision that you made in this chat.

The code on the page is real:
- Copy 3 to 12 whole lines, at most 24, from \`git show HEAD:<path>\`, with no line left out. Each piece is <pre data-file="src/a.ts" data-from="12">, where data-from is the number of its first line, and its path and line stand above it. For lines from before the change add data-rev with that commit. Escape &, < and >. Write each <pre> in the page's HTML, not in its script, and show and hide them.
- After you save the page, run this in the checkout with the page's id, and correct each piece that is wrong with page_edit:
${CHECK}

Saving it:
- Use page_write of the "${ARTIFACTS_SERVER}" MCP server and an id that starts with explain-. Put <meta name="explains" content="owner/repository@<full commit>"> in the head for a change of this thread: its card then links to the page, and says so when a newer commit makes the page old. For other code leave it out.
- End the page with a quiet line: an agent wrote the text, and the code is from that commit.
- Test it with page_use: go through a walk and click a part.
- When you change the code again after this, correct the page too, with page_edit, and give it the new commit.`;
