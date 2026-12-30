import type { View } from "effect/ui";
import type { Html } from "effect/ui/html";
import { icon } from "./Icons.ts";
import { LayerFocus } from "../components/LayerFocus.ts";

/** The building blocks of the settings window: flat rows with a line between them. */

export type Children<Msg, R> = ReadonlyArray<View.Input<Msg, R>>;

/** A heading and the rows under it. */
export const settingsSection = <Msg, R = never>(
  h: Html.H<Msg>,
  title: string,
  ...children: Children<Msg, R>
) =>
  h.section
    .key(title)
    .class("st-section")
    .children(h.h2.class("st-title").children(title), ...children);

/** One setting: its name, a few words when they help, and its control at the right. */
export const settingsRow = <Msg, R = never>(
  h: Html.H<Msg>,
  row: {
    readonly key?: string;
    readonly label: string;
    readonly sub?: string | null;
    readonly lead?: View.Input<Msg, R>;
  },
  ...controls: Children<Msg, R>
) =>
  h.div
    .key(row.key ?? row.label)
    .class("st-row")
    .children(
      row.lead ?? null,
      h.div
        .class("st-text")
        .children(
          h.span.class("st-label").children(row.label),
          row.sub === undefined || row.sub === null || row.sub === ""
            ? null
            : h.span.class("st-sub").children(row.sub),
        ),
      ...controls,
    );

/** One choice of a few, all in view. No value is selected when `value` is null. */
export const segments = <Msg, A extends string>(
  h: Html.H<Msg>,
  label: string,
  options: ReadonlyArray<readonly [value: A, label: string]>,
  value: A | null,
  pick: (value: A) => Msg,
) =>
  h.div
    .class("segmented")
    .attr("role", "radiogroup")
    .attr("aria-label", label)
    .children(
      options.map(([option, text]) =>
        h.button
          .key(option)
          .class("segment", option === value && "selected")
          .attr("type", "button")
          .attr("role", "radio")
          .attr("aria-checked", option === value ? "true" : "false")
          .on("click", pick(option))
          .children(text),
      ),
    );

export const toggle = <Msg>(h: Html.H<Msg>, label: string, on: boolean, message: Msg) =>
  h.button
    .class("switch", on && "on")
    .attr("type", "button")
    .attr("role", "switch")
    .attr("aria-checked", on ? "true" : "false")
    .attr("aria-label", label)
    .on("click", message)
    .children(h.span.class("switch-knob"));

export type Service = "github" | "linear" | "cloudflare";

/** A service's own logo on a white tile, as the model providers have. */
export const serviceLogo = <Msg>(h: Html.H<Msg>, service: Service) =>
  h.span
    .class("logo-tile")
    .attr("aria-hidden", "true")
    .children(h.img.attrs({ src: `/logos/${service}.svg`, alt: "", width: "22", height: "22" }));

/** A small window over the settings, for one service: the steps to connect it, or its details. */
export const serviceDialog = <Msg, R = never>(
  h: Html.H<Msg>,
  dialog: {
    /** Null for one with no logo of its own. */
    readonly service: Service | null;
    readonly title: string;
    /** How far a setup of several steps is; null when there are none. */
    readonly progress: { readonly step: number; readonly of: number } | null;
    readonly close: Msg;
  },
  ...children: Children<Msg, R>
) =>
  h.div
    .key("dialog")
    .class("sheet-layer st-dialog-layer")
    .children(
      h.button
        .class("sheet-scrim")
        .attr("type", "button")
        .attr("aria-label", "Close")
        .on("click", dialog.close),
      h.div
        .class("auth-sheet st-dialog")
        .onMount(LayerFocus())
        .attr("role", "dialog")
        .attr("aria-modal", "true")
        .attr("aria-label", dialog.title)
        .children(
          h.div.class("st-dialog-head").children(
            dialog.service === null ? null : serviceLogo(h, dialog.service),
            h.h2.class("st-dialog-title").children(dialog.title),
            h.button
              .class("icon-button")
              .attr("type", "button")
              .attr("aria-label", "Close")
              .on("click", dialog.close)
              .children(icon(h, "close", 17)),
          ),
          dialog.progress === null
            ? null
            : h.div
                .class("st-steps")
                .attr("role", "img")
                .attr("aria-label", `Step ${dialog.progress.step} of ${dialog.progress.of}`)
                .children(
                  Array.from({ length: dialog.progress.of }, (_, index) =>
                    h.span
                      .key(String(index))
                      .class("st-step", index < (dialog.progress?.step ?? 0) && "done"),
                  ),
                ),
          ...children,
        ),
    );

/** The button of a service's row: Connect until it is connected, then Manage. */
export const serviceButton = <Msg>(
  h: Html.H<Msg>,
  name: string,
  text: "Connect" | "Finish" | "Manage",
  message: Msg,
) =>
  h.button
    .class("button", text !== "Manage" && "button-primary")
    .attr("type", "button")
    .attr("aria-haspopup", "dialog")
    .attr("aria-label", `${text} ${name}`)
    .on("click", message)
    .children(text);
