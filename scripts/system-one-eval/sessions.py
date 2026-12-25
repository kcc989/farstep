"""
Makes test cases for System One from real sessions of people with coding agents: the dataset
SWE-chat (Baumann and others, 2026, https://arxiv.org/abs/2604.20779, licence ODC-BY). The texts are
of other people, so they are not in this repository.

  curl -LO https://huggingface.co/datasets/cfahlgren1/SWE-chat/resolve/main/conversations.parquet
  uv run --with duckdb scripts/system-one-eval/sessions.py conversations.parquet cases.json
  bun scripts/system-one-eval.ts --sessions cases.json

Messages: the sessions that a person had in one repository stand for the threads of a project. The
right thread is the session where the person wrote the message, or a new one for its first message.
Ends of turns: the last messages in `ends.json`. The labels there were written before the model ran.
"""

import json
import random
import re
import sys
from pathlib import Path

import duckdb

source, target = sys.argv[1:]
random.seed(20261224)

NOT_A_PERSON = re.compile(
    r"(This session is being|You are |Base directory|Caveat|Implement the following plan"
    r"|Request interrupted|# |Stop hook|Tool loaded|Your task)"
)


def human(text):
    """Whether a person typed it: no pasted plan, log or note of a program."""
    text = text.strip()
    return (
        text != ""
        and text[0] not in "<[{#"
        and text.isascii()
        and NOT_A_PERSON.match(text) is None
        and "```" not in text
        and "</" not in text
        and len(text.split()) <= 150
    )


turns = duckdb.execute(
    """select turn_id, session_id, repo_id, user_id, role, content, epoch(timestamp) from read_parquet(?)
    where is_conversational and timestamp is not null and content is not null
    order by timestamp, turn_number""",
    [source],
).fetchall()


def messages():
    people = {}
    for turn in turns:
        people.setdefault((turn[2], turn[3]), []).append(turn)

    for rows in people.values():
        if len({row[1] for row in rows}) < 5:
            continue

        sessions, said, new, old = {}, [], [], {}

        for turn, session, _, _, role, text, at in rows:
            now = sessions.get(session)
            typed = role == "user" and human(text)

            if typed and len(text.split()) >= 4:
                open_ones = [
                    (key, one)
                    for key, one in sessions.items()
                    if one["first"] and (one["last"] or key == session)
                ]
                open_ones = sorted(open_ones, key=lambda item: -item[1]["at"])[:15]
                case = {
                    "id": turn,
                    "message": text.strip(),
                    "truth": "new" if now is None else session,
                    "threads": [
                        {"id": key, "first": one["first"], "last": one["last"][:2000]}
                        for key, one in open_ones
                    ],
                    "before": said[-4:],
                }
                if len(open_ones) >= 4:
                    if now is None:
                        new.append(case)
                    elif now["last"] and session in dict(open_ones):
                        old.setdefault(session, []).append(case)

            if now is None:
                now = sessions[session] = {"first": "", "last": "", "at": at}
            if typed:
                now["first"] = now["first"] or text.strip()[:1500]
                said.append(text.strip()[:1000])
            if role == "assistant" and len(text.split()) >= 8:
                now["last"] = text.strip()
            now["at"] = at

        # One message of each session, so that a long one does not count more.
        ones = [random.choice(cases) for cases in old.values()]
        yield from random.sample(new, min(6, len(new)))
        yield from random.sample(ones, min(9, len(ones)))


def ends():
    labels = {one["id"]: one for one in json.loads((Path(__file__).parent / "ends.json").read_text())}
    asked = {}
    for turn, session, _, _, role, text, _ in turns:
        if role == "user" and human(text):
            asked[session] = text.strip()
        elif turn in labels and session in asked:
            yield {**labels.pop(turn), "asked": asked[session], "last": text.strip()}


cases = {"messages": list(messages()), "ends": list(ends())}
Path(target).write_text(json.dumps(cases))
print({name: len(found) for name, found in cases.items()})
