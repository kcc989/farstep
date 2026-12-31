---
name: Farstep
description: A quiet gray workspace for coding agents, where color says only what needs you.
colors:
  forest: "#2F8A57"
  signal: "#2350E6"
  signal-dark: "#7C9BFF"
  notice: "#2F62D9"
  danger: "#C93A27"
  danger-dark: "#F0705E"
  comment: "#FFF7DB"
  comment-dark: "#332C14"
  comment-line: "#E8CB72"
  comment-line-dark: "#80681F"
  comment-ink: "#7A5600"
  comment-ink-dark: "#EBC55C"
  comment-mark: "#FFE38F"
  comment-mark-dark: "#5C4B17"
  canvas: "#F3F5F3"
  canvas-dark: "#131413"
  side: "#F3F5F3"
  side-dark: "#232524"
  sheet: "#FFFFFF"
  sheet-dark: "#181918"
  raised: "#FFFFFF"
  raised-dark: "#222423"
  sunken: "#F7FAF8"
  sunken-dark: "#121312"
  bubble: "#EFF1EF"
  bubble-dark: "#2A2C2A"
  line: "#E6E8E7"
  line-dark: "#292B2A"
  track: "#E1E4E2"
  track-dark: "#323432"
  ink: "#171716"
  ink-dark: "#EDEDEA"
  prose: "#25251F"
  prose-dark: "#E2E2DD"
  ink-2: "#55554F"
  ink-2-dark: "#B0B0AA"
  ink-3: "#73736E"
  ink-3-dark: "#86867F"
  on-ink: "#FFFFFF"
  on-ink-dark: "#171716"
  code-keyword: "#7A3E9D"
  code-keyword-dark: "#C9A3E6"
  code-string: "#3D6B3A"
  code-string-dark: "#A3C99B"
  code-number: "#8A5A00"
  code-number-dark: "#DCB878"
  hue-gray: "#66665F"
  hue-gray-dark: "#A5A59E"
  hue-violet: "#6D4AD8"
  hue-violet-dark: "#A78BFA"
  hue-blue: "#1F74B8"
  hue-blue-dark: "#6CB2F5"
  hue-teal: "#0F7A6B"
  hue-teal-dark: "#4CC9B0"
  hue-green: "#3E7D24"
  hue-green-dark: "#86CB6C"
  hue-orange: "#B3560F"
  hue-orange-dark: "#F2A065"
  hue-pink: "#B93A7E"
  hue-pink-dark: "#EE8FBE"
typography:
  title:
    fontFamily: 'Figtree, ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif'
    fontSize: "26px"
    fontWeight: 600
    lineHeight: 1.1
    letterSpacing: "-0.02em"
  card-title:
    fontFamily: 'Figtree, ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif'
    fontSize: "20px"
    fontWeight: 600
    lineHeight: 1.3
  heading:
    fontFamily: 'Figtree, ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif'
    fontSize: "18px"
    fontWeight: 600
    lineHeight: 1.4
  prose:
    fontFamily: 'Figtree, ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif'
    fontSize: "15.5px"
    fontWeight: 400
    lineHeight: 1.5
  ui:
    fontFamily: 'Figtree, ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif'
    fontSize: "14px"
    fontWeight: 400
    lineHeight: 1.5
  control:
    fontFamily: 'Figtree, ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif'
    fontSize: "13px"
    fontWeight: 500
    lineHeight: 1.5
  meta:
    fontFamily: 'Figtree, ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif'
    fontSize: "12.5px"
    fontWeight: 400
    lineHeight: 1.5
  code:
    fontFamily: '"Geist Mono", ui-monospace, "SF Mono", Menlo, monospace'
    fontSize: "12.5px"
    fontWeight: 400
    lineHeight: 1.5
  micro:
    fontFamily: 'Figtree, ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif'
    fontSize: "11px"
    fontWeight: 500
    lineHeight: 1.4
rounded:
  small: "6px"
  control: "8px"
  button: "9px"
  card: "12px"
  sheet: "14px"
  composer: "18px"
  window: "20px"
  pill: "999px"
spacing:
  hair: "2px"
  xs: "4px"
  sm: "6px"
  md: "8px"
  lg: "12px"
  xl: "16px"
  page: "24px"
components:
  button-primary:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.on-ink}"
    typography: "{typography.control}"
    rounded: "{rounded.button}"
    padding: "0 14px"
    height: "36px"
  button:
    backgroundColor: "{colors.raised}"
    textColor: "{colors.ink}"
    typography: "{typography.control}"
    rounded: "{rounded.button}"
    padding: "0 14px"
    height: "36px"
  send-button:
    backgroundColor: "{colors.forest}"
    textColor: "#FFFFFF"
    rounded: "{rounded.pill}"
    size: "32px"
  icon-button:
    rounded: "{rounded.control}"
    size: "36px"
  composer:
    backgroundColor: "{colors.raised}"
    rounded: "{rounded.composer}"
    padding: "10px"
    width: "720px"
  input:
    backgroundColor: "{colors.sunken}"
    textColor: "{colors.ink}"
    rounded: "{rounded.button}"
    padding: "8px 12px"
    height: "38px"
  card:
    backgroundColor: "{colors.raised}"
    rounded: "{rounded.card}"
    padding: "16px 18px"
  side-row:
    textColor: "{colors.ink}"
    typography: "{typography.ui}"
    rounded: "{rounded.button}"
    padding: "0 10px"
    height: "34px"
  pill:
    backgroundColor: "{colors.sunken}"
    textColor: "{colors.ink-2}"
    rounded: "{rounded.pill}"
    padding: "0 9px"
    height: "24px"
---

# Design System: Farstep

The values come from `packages/design/src/Tokens.ts`. When this file and the tokens differ, the
tokens are right: correct this file.

## Overview

**Creative North Star: "The Quiet Desk"**

Farstep is a place to give work away and come back to it. The chat is the page. Everything around it is quiet gray, set in one friendly sans, and drawn with hairlines. When something waits for the person, one blue dot says so, and it is easy to find because little else has color.

The look is flat and light. A surface stands apart by its shade and a one pixel line, not by a heavy shadow. Controls stay small and plain, and show more only when the pointer or a press asks for it. The fun is in small things: three dots that swell while an agent works, a light that passes over the words of what it does now, a press that answers.

It is not a dashboard and not a terminal. It does not use decoration to say that it is about AI, and it does not copy the colors of another product.

**Key Characteristics:**

- Gray surfaces with a hint of green, in light and dark.
- Color has a job, or it is not there.
- One sans for all text, weights 400, 500 and 600.
- Hairlines and shade in place of depth.
- Small motion that answers the person or shows live work.
- The web app and the Mac app look the same.

## Colors

Grays that hold a hint of Forest green, one blue that asks for attention, and nothing else by default.

### Primary

- **Forest** (#2F8A57): the send button and the logo. The logo has two greens: a ring and a darker base, Forest and #1F6941 on light, #5DB681 and Forest on dark. Forest also colors the three dots of an agent at work and the icon of an open pull request.

### Secondary

- **Signal blue** (#2350E6, dark #7C9BFF): what needs the person. The dot of a waiting project, "Waits for you", links that act at once, the focus ring, and the matches of Find: a light fill, and the full color for the one that the person is at.
- **Notice blue** (#2F62D9): a fill with white text, for counts and the button "New messages".

### Tertiary

- **Project colors** (gray, violet, blue, teal, green, orange, pink): each project has one. It colors the project's icon, and at 15% over the sheet it fills the owner's messages in that project.
- **Comment yellow** (card #FFF7DB, dark #332C14; line #E8CB72, dark #80681F; ink #7A5600, dark #EBC55C; mark #FFE38F, dark #5C4B17): a comment on a document, a diff or a page, as a marker pen on paper. The mark goes over the words that the comment is about. Its ink also colors the icon of a thread that waits on the person. A resolved comment is gray again. In the chat, comments that were sent have no yellow: they stand on a card as a page has, and the owner's words in it have the color of their messages.
- **Alert red** (#C93A27, dark #F0705E): a failure, a lost sign-in or a removal. It colors a small icon or a word, not a whole box.
- **Code colors** (keyword #7A3E9D, dark #C9A3E6; string #3D6B3A, dark #A3C99B; number #8A5A00, dark #DCB878): only in code and in a diff. In a diff, the count of added lines is #27774A (dark #5DB681), and the removed one is #9E2F20 (dark #F0907F).

### Neutral

- **Ink** (#171716, dark #EDEDEA): titles, controls and the primary button.
- **Prose ink** (#25251F, dark #E2E2DD): the text of an agent.
- **Second ink** (#55554F, dark #B0B0AA) and **third ink** (#73736E, dark #86867F): supporting text, then labels, times and hints.
- **Sheet** (#FFFFFF, dark #181918): the chat and the pages. **Side** (#F3F5F3, dark #232524) is the sidebar, which in dark is lighter than the chat.
- **Raised** (#FFFFFF, dark #222423): cards, menus and the message box. **Sunken** (#F7FAF8, dark #121312): fields, code and notices.
- **Hairline** (#E6E8E7, dark #292B2A): borders and dividers. **Bar line** (#DADDDB, dark #363837): the line under a bar at the top and beside the side panel, a little clearer. **Track** (#E1E4E2, dark #323432): what is off.
- **On the sidebar**, which is not white, the grays are a step stronger: hover (#EBEDEC, dark #2D2F2D), the chosen row (#E0E3E1, dark #393B3A), second ink (#4F4F4A, dark #C4C2BB), third ink (#6E6E69, dark #A09D96) and track (#D6D9D7, dark #323432). A letter in place of a picture stands on #DEE0DE (dark #444644).

### Named Rules

**The Four Jobs Rule.** Color has four jobs: Forest for the send button and the logo, blue for what needs the person, the project's own color for its icon and the owner's messages in it, and yellow for comments and for the icon of a waiting thread. All else stays gray. Two marks are green, as people know them: the count of added lines, and the check on the answer that the person picked.

**The Ink Action Rule.** The main button of a card or a form is ink, not green. Green on a button means send.

A weather card is a picture of the sky, so it keeps its own colors with white text.

## Typography

**Body Font:** Figtree (with ui-sans-serif and system-ui)
**Label/Mono Font:** Geist Mono (with ui-monospace, SF Mono)

Figtree is round and light, so small gray text stays friendly. Size and shade make the hierarchy. Weight goes no higher than 600.

### Hierarchy

- **Title** (600, 26px, 1.1, -0.02em): the one title of a page.
- **Card title** (600, 20px, 1.3): the name of a settings page, a large number on a card.
- **Heading** (600, 18px, 1.4): a section of a page. A heading in the text of an agent has the size of the prose, because an answer does not have large headings.
- **Prose** (400, 15.5px, 1.5): the text of an agent, the owner's messages and the message box.
- **UI** (400, 14px, 1.5): rows, menus, settings.
- **Control** (500, 13px): buttons, tabs, segments.
- **Meta** (400, 12.5px): times, hints, the second line of a row.
- **Code** (400, 12.5px, Geist Mono): code, commands, branches, files.
- **Micro** (500, 11px): counts, badges and letters in a small tile. Nothing is smaller.

Numbers that change, such as time and cost, use tabular figures.

### Named Rules

**The One Sans Rule.** All text is Figtree. Code, branches, commands and file names are Geist Mono. There is no serif anywhere, the name of the product included.

**The Small Set Rule.** A text size or a corner is one of the tokens. Do not write a number of pixels between two of them.

Three places have sizes of their own: the headings of farstep.dev, the titles of the pages that agents make (24px to 30px), and the temperature on a weather card (44px).

## Layout

- The sidebar (264px) stands flush beside the sheet, split by a hairline. The person can resize and collapse it, and the panel at the right too.
- The chat is one centered column: 680px for the text, 720px for the message box. Pages are at most 824px wide, with 24px between their parts.
- The bar of the chat and the bar of the panel are two bars with a line between them. Do not merge them.
- One turn of an agent reads as one piece: 10px between its parts, 28px around a message of the owner.
- Space inside a control or a row is 6, 8 or 12px. Lists are rows with hairlines, not cards in a grid.
- Below 760px a bar at the foot of the screen has New chat, Projects and Inbox, as icons with a gray pill behind the one on show. Two round buttons at the top open the menu, which has the chats and the projects, and the search. A chat has a way back in place of both bars, and its message box at the foot. The panel covers the chat, and windows, the model menu and dropdowns come up from the foot of the screen.
- Tools of a message show on hover and take no room in the text.

## Elevation & Depth

Flat. Shade separates the areas, and a hairline draws the edge. A shadow is soft and small, and each one includes its own hairline. In dark, a faint light on the top edge does the work of the shadow.

### Shadow Vocabulary

- **Group** (`--shadow-group`): a set of rows in a box. Almost only the hairline.
- **Control** (`--shadow-control`): buttons, chips, the chosen segment.
- **Composer** (`--shadow-composer`): the message box.
- **Card** (`--shadow-card`): a card that stands alone, such as a pull request.
- **Lift** (`--shadow-lift`): the pull request chip and the arrow, which float on the text of a chat. A soft shadow and almost no line.
- **Float** (`--e2`): menus and windows, the only things above the page.

### Named Rules

**The Hairline Rule.** If a surface needs a border, it is one pixel, on all sides, in the line color. A colored edge on one side is never an accent.

## Shapes

- Corners are soft and follow size: 6px for a chip in the text, a key or a small tile, 8px for icon buttons and tabs, 9px for buttons, fields and rows of the sidebar, 12px for cards and menus, 18px for the message box and messages, 20px for windows. A shape under 5px, such as the stop square or a bar of a chart, is a drawing and keeps its own corner.
- Full rounds (999px) are for send, chips, pills, dots and switches.
- Icons are outlines on a 24 unit grid, drawn at about 17px with a 1.8 stroke and round ends.
- The logo is a ring that runs down three steps, and a base below them. An open groove separates the two and shows what is behind. In the app it has no tile behind it.
- The logo is also the one picture for a place with nothing in it (`scene` in `Icons.ts`): a hill with a gray sky in the ring and small trees on the steps. It stands still, uses no other color, and shows only in an empty Inbox and on "Page not found".

## Components

### Buttons

Small and plain. One primary button in a card at most.

- **Primary:** ink with on-ink text, 36px high, 0 14px. Hover: 86% opacity.
- **Default:** raised, with the control shadow. Hover: sunken. In windows of settings it is a soft gray fill with no edge.
- **Quiet:** no fill and no edge, for the second choice, such as "Dismiss".
- **Icon:** 36px square, 8px corners, gray icon. Hover: a gray fill.
- **States:** a press scales to 0.97 (0.95 for an icon). Disabled is 45% opacity. Focus is a 2px signal ring with a 2px gap.
- **Removal:** the words are red. The button is not a red fill.

### Message box

The heart of the product. One raised box with round 18px corners that grows with the text. It holds the plus, the text, the microphone and a round send button: Forest when there is something to send, gray when not. While the agent works, the same place holds Stop, in ink, because a stop is not a send. The model and the usage ring stand below the box as small plain text.

### Messages

The owner's message is a bubble at the right in the project's color, as Markdown with the line breaks that they typed. A task that another agent gave to the thread is no bubble: it is a sunken card across the column, and its head has the fork mark, "Started by the agent in" and a link to that thread. The agent's answer has no bubble and no label: it is text on the page. Its steps fold into one gray line in the past tense ("Ran 2 commands"), which opens on a press.

### Status

- **Working:** three dots that swell in turn, the action and the time ("Running a command 6m 38s"). Green, in the chat. In a list, a thread that works has the spinner.
- **Waiting on you:** a yellow ring with its right half full. **Ready for review:** an outline check. **Landing:** a merge mark. **Idle:** a ring of dots. **Resolved:** a check. **Lost sign-in:** a small red alert.
- Any other short wait is a thin spinner.
- **The Threads tab** has four groups: Waiting on you, Working, Idle and Resolved. The icon of a row is the one of its group. A row is the title and the time, one gray line on what the thread needs, does or said last, and its changes on a thin branch that comes down from the icon: an open one in Forest, a merged one in gray, and a count for more than two of a kind.

### Chips and pills

A pill (24px, sunken, hairline) names a state beside a title. The state of a thread has the same words and the same group in the pill, the Threads tab, the project chat and the search (`threadStatus`). A chip (30px, mono) holds a value that a person can remove.

### Cards

Raised, 12px corners, 16px 18px. A title, one or two lines of gray text, then the actions. A card is for one thing that needs a look or an answer: a change, a question, an offer.

A card that asks for a decision has the question as its title, in the size of the prose, then the facts, then a line across the card, then a row for each answer: a number, what the answer is, and in gray what happens after it. No answer is a primary button. The card may say "Recommended" in a gray pill, but never for a command or for something that a check stopped. A card about the work of another thread has the name of that thread above the question, as a link that opens it, also after the answer. Short results, the link to the change and "Exact input" share one row. The last row takes the person's own words, with no box around the field. After the answer the card shrinks to its question and the answer that the person picked or wrote, with a green check. It stands where they gave the answer. A press on the question shows the other answers too.

### Fields

Sunken, 9px corners, inner hairline, 38px high. Focus darkens the line and adds a soft signal ring of 3px. A segmented control has a sunken track with a raised choice. A switch is ink when on.

A choice from a list is a field that opens a menu (`Dropdown.ts` in the web app, `select.rs` in the Mac app), not the select of the browser or the system.

### Navigation

Rows of 34px with an icon and a name. Hover and the chosen row are gray fills, never a color or an edge. A blue dot at the end says that something in it waits.

### Menus and windows

Raised, with the float shadow. A menu grows from its button (0.96 to 1), a window settles (0.97 to 1), and both close at once. Settings are one window with a search field and few pages. Do not add a page when a row does it.

**The Own Parts Rule.** Farstep draws each menu, select, popover and dialog itself, never with those of the browser or the system. In the Mac app, `Tx::popup_menu` is right: `menu.rs` gets each of its menus and `ui/menu.rs` draws it, also the menu of a right click in a text field. Only what an app cannot draw stays native: the menu bar, the panels to open and save a file, Quick Look for a type of file that Farstep has no preview for, notifications, and what a web page inside the app shows. `bun run stack:check` finds the rest, and CI runs it.

**The Keyboard Rule.** A window or menu takes the keyboard when it opens, Tab stays inside, and closing gives the focus back to what opened it. In a menu the arrows, Home, End and Enter work. One that the pointer opened shows no ring, and no field has the cursor unless the window is there to type in. In the web app each one has `LayerFocus`; in the Mac app Rune's `modal` does it, with `autofocus` where the first field must not get the cursor.

### Errors and empty states

An error is a sunken box with a small red icon: what failed, what to do, and the technical text behind "Details". An empty state says what will be here and gives the action that starts it.

Something that did not load has "Try again". Something that is deleted says so, and has a button to a place that is still there. Use the shared part for both: `LoadFailed.ts` in the web app, `ui/failed.rs` in the Mac app. When only a later read fails, what is on show stays.

A field, a list or a card shows only when its data is loaded. Until then its place says "Loading". An
empty field, "none yet" or a question that has an answer already is wrong, also for a moment.

### Text in its box

Text never leaves its box, is never cut with no "…", and never lies on other text, whatever a person or an agent calls a thing.

- A sentence goes on in the next line, in the middle of a word when that word alone is too long. The web app does so everywhere (`overflow-wrap` on `body`); in a row, the text also needs `min-width: 0`. In the Mac app, write `.wraps()`.
- A name on one line ends with "…". It needs `min-width: 0` in a row (`.shrink().truncate()` in the Mac app).
- A short word never breaks: "Claude" beside a long name stays whole.
- Of two texts on one line, the long one gives way. A time, a count and a state stay whole: `flex: none`.
- A button is never wider than its place, and its words end with "…".
- A table, code and a row of tabs can scroll sideways.

CI measures this on the drawn screens of both apps, with names that are far too long, in wide, middle and narrow windows, and after a press on each kind of button: `bun scripts/text-fit/mac.ts` (after `cargo build` in `native/mac`) and `bun scripts/text-fit/web.ts`. Each fault gets a line and a picture. A new screen gets its scene (`SCENES` in the Mac app) else nobody measures it, or its address (`all` in `web.ts`, which fails when a route of the app is missing). A new field of the sample data that holds a name goes in `scripts/dev-long.ts`.

### Motion

- 150ms for a hover, a press and a menu, 200ms for a window, 300ms for a sheet on a phone. Only opacity and transform move.
- Nothing that a key opens moves, and closing is always at once.
- Another place (a page, a thread, a tab, the way back) shows at once: nothing slides or fades in (`beside::arrive` in the Mac app).
- With reduced motion nothing moves or loops. Signs of work pulse in place.

## What the check finds

`bun run stack:check` fails on the faults that the owner corrected before, and CI runs it. The rules are in `scripts/design-rules.ts`:

- **Parts:** a menu, select, popover or dialog of the browser or the system (`stack-check.ts`).
- **Keyboard:** in the web app, a window or menu with no `LayerFocus`.
- **Motion:** in the web app, a slide, a fade in, a new size or a loop on something that is not in the list `moves`, and motion over 300ms. In the Mac app, each call of Rune that adds motion, and an app that does not call `beside::arrive`.
- **Color:** a color that is not a token, a token that this file does not name, and a colored line on one side.
- **Text and shape:** a serif, a weight over 600, a size or a corner that is no token, and a sparkle or a wrench icon. In the Mac app, text that wraps in a way that can leave its box.
- **Words:** an artifact that is called a page, and a count of "repairs" or "rounds".

When it fails, change the design, not the rule. An exception goes in the list in that file with its reason, and only when the owner asked for it or when it is a drawing. The check does not see what depends on the running app: two back arrows, or a field that is empty before its data is there. Look at a picture for those. Text that leaves its box has a check of its own ("Text in its box").

When the owner corrects a part of the design for the second time, add a rule there if the source can show the fault.

## Do's and Don'ts

### Do:

- **Do** take each color, size, radius and duration from `packages/design/src/Tokens.ts`. Add a token there when none fits.
- **Do** check light and dark, and a phone width, for each change of what people see.
- **Do** make the same change in the web app and the Mac app.
- **Do** show the state of a thread with its glyph and its word, so that color is never the only sign.
- **Do** write labels in sentence case, with a verb that says what happens: "Review changes", "Go on without a revert".
- **Do** give each button with only an icon a label for screen readers.
- **Do** show models with the stacked layers icon, and providers with their own logos on a white tile.

### Don't:

- **Don't** use a menu, select, popover or dialog of the browser or the system.
- **Don't** use a sparkle icon for AI.
- **Don't** put a colored line on the left edge of a comment, card or notice.
- **Don't** use a serif font.
- **Don't** color rows, tabs, buttons or the sidebar for looks.
- **Don't** add depth: no glow, no gradient on a surface, no large shadow on a thing that does not float.
- **Don't** take colors from Claude or another product.
- **Don't** use a wrench icon for tools.
- **Don't** put more controls in the message box. It holds the plus, the text, the microphone and send. The model, the effort and the usage ring stand below it.
- **Don't** move the search palette, or anything that a key opens.
