import type { Html } from "effect/ui/html";
import type { Trail, Way } from "../client/Trail.ts";
import { icon } from "./Icons.ts";

/** Back and forward, at the far end of the sidebar's top row. Dim when there is no place to go to that way. */
export const arrows = <Msg>(h: Html.H<Msg>, trail: Trail | null, go: (way: Way) => Msg) => {
  const arrow = (way: Way, label: string) =>
    h.button
      .key(way)
      .class("icon-button side-arrow")
      .attr("type", "button")
      .attr("aria-label", label)
      .attr("title", label)
      .disabled(trail?.[way] !== true)
      .on("click", go(way))
      .children(icon(h, way));

  return trail === null ? null : [arrow("back", "Back"), arrow("forward", "Forward")];
};
