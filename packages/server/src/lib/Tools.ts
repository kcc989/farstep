/**
 * Farstep's own scripts for a workspace (packages/server/workspace). The server writes them into
 * the container at each start, so they are not part of the image: a change of a script needs no
 * new image, and saved workspaces, which restore only on their own image, stay good.
 */
import AGY_GATE from "../../workspace/bin/agy-gate?raw";
import AGY_MAIL from "../../workspace/bin/agy-mail?raw";
import BROWSER from "../../workspace/bin/browser?raw";
import CHAT_TURN from "../../workspace/bin/chat-turn?raw";
import END_TURN from "../../workspace/bin/end-turn?raw";
import INSTALL_BROWSER from "../../workspace/bin/install-browser?raw";
import READ_TURN from "../../workspace/bin/read-turn?raw";
import STOP_TURN from "../../workspace/bin/stop-turn?raw";
import TURN from "../../workspace/bin/turn?raw";
import TYPE_ERRORS from "../../workspace/bin/type-errors?raw";
// oxlint-disable-next-line import/default -- `?raw` gives the text of the file as the default.
import BROWSERD from "../../workspace/browser/browserd.mjs?raw";

export const TOOLS_DIR = "/opt/farstep";

/** Each file by its path under TOOLS_DIR. */
export const TOOLS = {
  "bin/agy-gate": AGY_GATE,
  "bin/agy-mail": AGY_MAIL,
  "bin/browser": BROWSER,
  "bin/chat-turn": CHAT_TURN,
  "bin/end-turn": END_TURN,
  "bin/install-browser": INSTALL_BROWSER,
  "bin/read-turn": READ_TURN,
  "bin/stop-turn": STOP_TURN,
  "bin/turn": TURN,
  "bin/type-errors": TYPE_ERRORS,
  "browser/browserd.mjs": BROWSERD,
} as const;

/**
 * Writes the files given as pairs of path and text. A file with the same text stays as it is. A
 * new one takes its place in one step, because a script of a running turn can be open. When the
 * disk is full, the script from before is better than none.
 */
const WRITE = `mkdir -p "$1" && cd "$1" && shift || exit 1
while [ $# -gt 0 ]; do
  if ! printf %s "$2" | cmp -s - "$1"; then
    new="$1.new.$$"
    { mkdir -p "$(dirname "$1")" && printf %s "$2" > "$new" && chmod 755 "$new" && mv -f "$new" "$1"; } ||
      { rm -f "$new"; [ -s "$1" ] || exit 1; }
  fi
  shift 2
done`;

/** The command that puts the scripts into a workspace. Linux takes at most 128 KiB in one argument. */
export const writeTools = (dir = TOOLS_DIR): ReadonlyArray<string> => [
  "sh",
  "-c",
  WRITE,
  "sh",
  dir,
  ...Object.entries(TOOLS).flat(),
];
