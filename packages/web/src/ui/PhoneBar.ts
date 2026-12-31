import type { Html } from "effect/ui/html";
import { AppRoute, type Section } from "../routes.ts";
import { icon, type IconName } from "./Icons.ts";

interface PhoneTab {
  readonly label: string;
  readonly glyph: IconName;
  readonly href: string;
  readonly sections: ReadonlyArray<Section>;
}

/** Keep them few: the menu at the top has the rest. The sidebar hides its rows for these on a phone. */
const TABS: ReadonlyArray<PhoneTab> = [
  { label: "New chat", glyph: "chat", href: AppRoute.Home.href(), sections: ["home"] },
  {
    label: "Projects",
    glyph: "projects",
    href: AppRoute.Projects.href(),
    sections: ["projects", "newProject"],
  },
  { label: "Inbox", glyph: "inbox", href: AppRoute.Inbox.href(), sections: ["inbox"] },
];

/**
 * The bar at the foot of a phone's screen, where the thumb is. A chat and a thread have none: their
 * message box stands there, and they have a way back at the top.
 */
export const phoneBar = <M>(h: Html.H<M>, section: Section, waiting: number) =>
  h.nav
    .class("phone-bar")
    .attr("aria-label", "Main")
    .children(
      ...TABS.map(({ glyph, href, label, sections }) => {
        const here = sections.includes(section);
        const count = glyph === "inbox" ? waiting : 0;

        return h.a
          .key(label)
          .class("phone-tab", here && "selected")
          .attr("href", href)
          .attr("aria-label", count === 0 ? label : `${label}, ${count} need you or are unread`)
          .attr("aria-current", here ? "page" : undefined)
          .children(
            icon(h, glyph, 22),
            count === 0
              ? null
              : h.span
                  .class("side-count")
                  .attr("aria-hidden", "true")
                  .children(count > 99 ? "99+" : String(count)),
          );
      }),
    );
