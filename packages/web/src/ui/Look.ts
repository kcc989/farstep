import { hueOf, iconOf, type Project, ProjectHue, ProjectIcon } from "@farstep/contract/Project";
import type { Html } from "effect/ui/html";
import { icon } from "./Icons.ts";

/** The icons and colors a project can have. The menu stays open, so the owner can try some. */
export const lookPicker = <Msg>(
  h: Html.H<Msg>,
  project: Project,
  picked: {
    readonly hue: (hue: ProjectHue) => Msg;
    readonly icon: (name: ProjectIcon) => Msg;
  },
) => [
  h.div
    .key("hues")
    .class("look-hues")
    .attr("role", "group")
    .attr("aria-label", "Color")
    .children(
      ProjectHue.literals.map((hue) =>
        h.button
          .key(hue)
          .class("look-hue", `hue-${hue}`)
          .attr("type", "button")
          .attr("aria-label", hue)
          .attr("title", hue)
          .attr("aria-pressed", hue === hueOf(project) ? "true" : "false")
          .on("click", picked.hue(hue)),
      ),
    ),
  h.div
    .key("icons")
    .class("look-icons", `hue-${hueOf(project)}`)
    .attr("role", "group")
    .attr("aria-label", "Icon")
    .children(
      ProjectIcon.literals.map((name) =>
        h.button
          .key(name)
          .class("look-icon")
          .attr("type", "button")
          .attr("aria-label", name)
          .attr("title", name)
          .attr("aria-pressed", name === iconOf(project) ? "true" : "false")
          .on("click", picked.icon(name))
          .children(icon(h, name)),
      ),
    ),
];
