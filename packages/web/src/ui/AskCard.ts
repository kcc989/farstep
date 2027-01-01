import type { AskCard, AskChoice, AskFact } from "@farstep/contract/Ask";
import type { ProjectRef } from "@farstep/contract/Project";
import { snippetOf, type ThreadSummary } from "@farstep/contract/Thread";
import * as Effect from "effect/Effect";
import { Component, Mount } from "effect/ui";
import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { writtenWords, wordsToAllow } from "../components/Words.ts";
import { icon } from "./Icons.ts";

/** The parts of a card that waits for the person: an agent's question, or a call to allow. */

/** A question that comes in takes the focus, so number keys answer it. Not from half a message. */
export const FocusQuestion = Mount.make("FocusQuestion", {}, (card: HTMLDivElement) =>
  // On a chat that opens, the message box takes the focus first.
  Effect.map(Effect.sleep(50), () => {
    const at = globalThis.document.activeElement;
    const typing = at instanceof HTMLTextAreaElement || at instanceof HTMLInputElement;

    if (!typing || (at.matches(".composer-input") && at.value.trim() === ""))
      card.focus({ preventScroll: true });

    return Component.noop;
  }),
);

/** Which choice a key picks, from 0. A number in the text field is text. */
export const pickedBy = (key: string, count: number) => {
  if (globalThis.document.activeElement instanceof HTMLInputElement) return null;

  const at = /^[1-9]$/.test(key) ? Number(key) - 1 : -1;

  return at >= 0 && at < count ? at : null;
};

/** The person's own words, in place of a choice. */
interface Own<M> {
  readonly hint: string;
  readonly text: string;
  readonly changed: (text: string) => M;
  readonly send: M;
  /** What stands at the end of the row while nothing is written. */
  readonly end?: View.Content<M, never>;
}

export const choiceRows = <M>(
  h: Html.H<M>,
  choices: ReadonlyArray<AskChoice>,
  picked: (index: number) => M,
  own: Own<M>,
) =>
  h.div.class("ask-choices").children(
    ...choices.map((choice, index) =>
      h.button
        .key(`choice-${index}`)
        .class("ask-choice")
        .attr("type", "button")
        .on("click", picked(index))
        .children(
          h.span
            .class("ask-key")
            .attr("aria-hidden", "true")
            .children(String(index + 1)),
          h.span
            .class("ask-words")
            .children(
              h.span
                .class("ask-label")
                .children(
                  snippetOf(choice.label),
                  choice.recommended === true
                    ? h.span.class("ask-best").children("Recommended")
                    : null,
                ),
              choice.says === "" ? null : h.span.class("ask-says").children(snippetOf(choice.says)),
            ),
        ),
    ),
    h.div
      .key("own")
      .class("ask-choice ask-own")
      .children(
        h.span.class("ask-key").children(icon(h, "pen", 13)),
        h.input
          .class("ask-field")
          .attr("placeholder", own.hint)
          .attr("aria-label", own.hint)
          .value(own.text)
          .on("input", ({ value }) => own.changed(value))
          .on(
            "keydown",
            ({ composing, key }) =>
              !composing && key === "Enter" && own.text.trim() !== "" ? own.send : undefined,
            { preventDefault: true },
          ),
        own.text.trim() === ""
          ? (own.end ?? null)
          : h.button
              .class("button button-small button-primary")
              .attr("type", "button")
              .on("click", own.send)
              .children("Send"),
      ),
  );

/** The threads that a question is about: more than one when one answer is for several. */
export const threadsOf = ({ thread, threads }: Pick<AskCard, "thread" | "threads">) =>
  threads ?? (thread === undefined ? [] : [thread]);

/** The threads that a question is about. A press opens one. */
export const threadLinks = <M>(
  h: Html.H<M>,
  threads: ReturnType<typeof threadsOf>,
  hrefs: ReadonlyArray<string>,
) => {
  const links = threads.flatMap((thread, index) => {
    const href = hrefs[index];

    return href === undefined
      ? []
      : [
          h.a
            .key(`thread-${thread.id}`)
            .class("ask-thread")
            .attr("href", href)
            .attr("title", `Open the thread “${thread.title}”`)
            .children(
              icon(h, "thread", 14, 1.7),
              h.span.children(thread.title),
              icon(h, "chevronRight", 12, 2),
            ),
        ];
  });

  return links.length > 1
    ? h.div
        .key("threads")
        .class("ask-threads")
        .children(...links)
    : (links[0] ?? null);
};

/** The most cards of threads that the project chat shows. More would push the chat itself away. */
export const THREAD_ASKS = 3;

/**
 * The threads that wait with a question, for the end of the project chat: the newest last. `beside`
 * stands next to the chat with its own card.
 */
export const askingThreads = (threads: ReadonlyArray<ThreadSummary>, beside: string | null) =>
  threads
    .flatMap(({ ask, id, kind, state, title, updatedAt }) =>
      kind === "worker" && state === "WaitingOnYou" && ask !== undefined && id !== beside
        ? [{ ask, id, title, updatedAt }]
        : [],
    )
    .toSorted((left, right) => left.updatedAt - right.updatedAt);

/** A question of a thread that only the thread shows whole, such as a long command or a form. */
export const askElsewhere = <M>(
  h: Html.H<M>,
  { ask, title }: ReturnType<typeof askingThreads>[number],
  href: string,
) =>
  h.div
    .class("ask ask-elsewhere")
    .attr("role", "group")
    .attr("aria-label", ask.text)
    .children(
      threadLinks(h, [{ id: ask.id, title }], [href]),
      h.div
        .class("ask-question")
        .children(
          ask.kind === "question" ? writtenWords(h, `away-${ask.id}-asked`, ask.text) : ask.text,
        ),
      h.a
        .class("button button-small")
        .attr("href", href)
        .children(h.span.class("button-name").children(ask.opens ?? "Answer in the thread")),
    );

/** Another project by its icon and name. A press opens it. */
export const projectLink = <M>(h: Html.H<M>, project: ProjectRef, href: string) =>
  h.a
    .class("project-link")
    .attr("href", href)
    .attr("title", `Open the project “${project.name}”`)
    .children(
      h.span.class("project-icon", `hue-${project.hue}`).children(icon(h, project.icon, 15)),
      h.span.children(project.name),
    );

/** The question whether two projects may message each other, with the message that waits. */
export const projectQuestion = <M>(
  h: Html.H<M>,
  id: string,
  card: AskCard,
  project: ProjectRef,
  href: string,
  answers: ReadonlyArray<{ readonly choice: AskChoice; readonly message: M }>,
) => {
  // The name ends the question, so a project with a name such as "this" does no harm.
  const at = card.question.lastIndexOf(project.name);
  const before = at < 0 ? `${card.question} ` : card.question.slice(0, at);
  const after = at < 0 ? "" : card.question.slice(at + project.name.length);
  const note = card.facts.flatMap(({ label, text }) => (label === null ? [text] : []));

  return [
    h.div
      .class("ask-project-head")
      .children(icon(h, "swap", 17), h.p.children(before, projectLink(h, project, href), after)),
    ...card.facts.flatMap(({ label, text }) =>
      label === null
        ? []
        : [
            h.div
              .key(label)
              .class("ask-project-message")
              .children(h.span.children(label), wordsToAllow(h, `${id}-${label}`, text)),
          ],
    ),
    note.length === 0 ? null : h.p.class("ask-project-note").children(note.join(" ")),
    h.div.class("ask-project-answers").children(
      ...answers.map(({ choice, message }, index) =>
        h.button
          .key(choice.label)
          .class("button", index === answers.length - 1 && "button-primary")
          .attr("type", "button")
          .attr("title", choice.says)
          .on("click", message)
          .children(h.span.class("button-name").children(choice.label)),
      ),
    ),
  ];
};

/**
 * A question with its answer: what was asked, and the answer that the person picked or wrote. A
 * press on the question shows the other answers too.
 */
export const answeredCard = <M>(
  h: Html.H<M>,
  {
    choices,
    id,
    open,
    question,
    ran,
    said,
    thread = null,
    toggled,
  }: {
    readonly id: string;
    /** Markdown when an agent wrote it. */
    readonly question: View.Content<M, never>;
    /** The command that the question was about. */
    readonly ran: string | null;
    readonly choices: ReadonlyArray<AskChoice>;
    /** The label of the choice, or the person's own words. */
    readonly said: string;
    readonly open: boolean;
    /** `threadLinks` */
    readonly thread?: View.Content<M, never> | null;
    readonly toggled: M;
  },
) => {
  const picked = choices.findIndex(({ label }) => label === said);
  const more = choices.some((_, index) => index !== picked);
  const head = h.div.class("ask-question").children(question);

  const line = (index: number, choice: AskChoice) =>
    h.li
      .key(String(index))
      .class("ask-answer", index === picked && "ask-picked")
      .children(
        h.span
          .class("ask-key")
          .attr("aria-hidden", "true")
          .children(index < 0 ? icon(h, "pen", 13) : String(index + 1)),
        h.span
          .class("ask-words")
          .children(
            h.div
              .class("ask-label")
              .children(
                index < 0 ? writtenWords(h, `${id}-said`, choice.label) : snippetOf(choice.label),
              ),
            open && choice.says !== ""
              ? h.span.class("ask-says").children(snippetOf(choice.says))
              : null,
          ),
        index === picked
          ? h.span
              .class("ask-check")
              .attr("role", "img")
              .attr("aria-label", "Your answer")
              .children(icon(h, "check", 16, 2))
          : null,
      );

  return h.div.class("ask closed answered").children(
    thread,
    more
      ? // The words can have links, which a button cannot hold. The end of a drag over them is no press.
        h.div
          .class("ask-head ask-head-more")
          .on("click", () =>
            globalThis.getSelection()?.isCollapsed === false ? undefined : toggled,
          )
          .children(
            head,
            // For the keyboard: its press goes up to the head.
            h.button
              .class("ask-more")
              .attr("type", "button")
              .attr("aria-expanded", open ? "true" : "false")
              .attr("title", open ? "Show only your answer" : "Show all answers")
              .children(icon(h, open ? "chevronDown" : "chevronRight", 14, 2)),
          )
      : h.div.class("ask-head").children(head),
    ran === null ? null : h.code.class("ask-ran").children(ran),
    h.ul
      .class("ask-answers")
      .children(
        ...choices.flatMap((choice, index) =>
          open || index === picked ? [line(index, choice)] : [],
        ),
        picked === -1 ? line(-1, { label: said, says: "" }) : null,
      ),
  );
};

/** A longer name, such as an address, stands above its value: beside it the value gets no room. */
const NAME_BESIDE = 24;

/** The name of the fact that is the agent's own words (`ApprovalCards.ts` of the server). */
const AGENT_SAYS = "The agent says";

const TONE_ICON = { good: "check", bad: "failed", plain: "info" } as const;

const SHORT_FACT = 60;

/** Only short sentences, such as the results of checks: they fit beside each other. */
export const inOneRow = (facts: ReadonlyArray<AskFact>) =>
  facts.every(({ label, text }) => label === null && text.length <= SHORT_FACT);

/** `messages`: each value with a name is a message to another project. The others are exact values. */
export const factRows = <M>(
  h: Html.H<M>,
  id: string,
  facts: ReadonlyArray<AskFact>,
  messages = false,
) =>
  facts.length === 0
    ? null
    : h.ul.class("ask-facts").children(
        ...facts.map((fact, index) =>
          h.li
            .key(String(index))
            .class(
              "ask-fact",
              `ask-${fact.tone}`,
              fact.label !== null && fact.label.length > NAME_BESIDE && "ask-above",
            )
            .children(
              fact.label === null
                ? icon(h, TONE_ICON[fact.tone], 15, 2)
                : h.span.class("ask-name").children(fact.label),
              h.div
                .class("ask-value")
                .children(
                  fact.label === AGENT_SAYS || (messages && fact.label !== null)
                    ? wordsToAllow(h, `${id}-fact-${index}`, fact.text)
                    : fact.text,
                ),
            ),
        ),
      );
