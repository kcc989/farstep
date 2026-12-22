import type { Html } from "effect/ui/html";
import { Resizes } from "../client/Sizes.ts";

/** The line a person drags to make a side part of the page wider or narrower. */
export const resizer = <Msg>(h: Html.H<Msg>, part: "sidebar" | "panel" | "beside", label: string) =>
  h.div
    .key(`resize-${part}`)
    .class("resizer", `resizer-${part}`)
    .attr("data-part", part)
    .attr("role", "separator")
    .attr("aria-orientation", "vertical")
    .attr("aria-label", label)
    .attr("title", "Drag to resize. Double-click to reset.")
    .attr("tabindex", "0")
    .onMount(Resizes());
