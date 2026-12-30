import {
  CLOUDFLARE_USAGE_TOKEN_URL,
  type CloudflareCost,
  type CloudflareCostLine,
  WORKERS_PLAN_USD,
} from "@farstep/contract/Cloudflare";
import { Invalid } from "@farstep/contract/Errors";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import {
  ConnectCloudflareCost,
  DisconnectCloudflareCost,
  GetCloudflareCost,
  RefreshCloudflareCost,
} from "../client/Rpc.ts";
import { icon } from "../ui/Icons.ts";
import { ago, money } from "../ui/View.ts";
import { loadFailed, lastGood } from "./LoadFailed.ts";

const Message = UiSchema.TaggedEnum({
  ChangedToken: { value: Schema.String },
  Submitted: {},
  ClickedRefresh: {},
  ClickedDisconnect: {},
  Done: { error: Schema.NullOr(Schema.String) },
});

/** An amount in its unit, short: "123.5", "41.3K", "7.4M". */
const amount = (value: number) => {
  if (value > 0 && value < 0.1) return "<0.1";

  return new Intl.NumberFormat("en-US", {
    notation: value >= 10_000 ? "compact" : "standard",
    maximumFractionDigits: 1,
  }).format(value);
};

/** Lines by product, the most expensive product first. */
const byProduct = (lines: ReadonlyArray<CloudflareCostLine>) =>
  [...Map.groupBy(lines, (line) => line.product)]
    .flatMap(([product, all]) => {
      const items = all.filter((line) => line.used > 0);

      return items.length === 0
        ? []
        : [{ product, items, costUsd: items.reduce((sum, line) => sum + line.costUsd, 0) }];
    })
    .toSorted((a, b) => b.costUsd - a.costUsd);

/** How many other resources of the account have a line; the others are one sum. */
const OTHERS_SHOWN = 10;

const dayName = (day: string) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });

/** Usage > Cloudflare: what this Farstep's own resources cost this month. Admins only. */
export const CloudflareCostSection = Html.component({
  name: "CloudflareCostSection",
  model: Schema.Struct({ token: Schema.String, notice: Schema.NullOr(Schema.String) }),
  message: Message,
  queries: { cost: { query: GetCloudflareCost, args: () => ({ refresh: false }) } },
})
  .make({
    init: () => ({ token: "", notice: null }),
    update: {
      ChangedToken: ($, { value }) => $.evolve({ token: value, notice: null }),
      Submitted: ($) =>
        $.model.token.trim() === ""
          ? $.evolve({ notice: "Paste the token first." })
          : $.evolve({ notice: null }).run(
              ConnectCloudflareCost.make({ token: $.model.token.trim() }).pipe(
                Command.match({
                  onSuccess: () => Message.Done({ error: null }),
                  onFailure: (error) =>
                    Message.Done({
                      error:
                        error instanceof Invalid
                          ? error.message
                          : "Could not check the token. Try again.",
                    }),
                }),
              ),
            ),
      ClickedRefresh: ($) =>
        $.evolve({ notice: null }).run(
          RefreshCloudflareCost.make({ refresh: true }).pipe(
            Command.match({
              onSuccess: () => Message.Done({ error: null }),
              onFailure: () => Message.Done({ error: "Could not read the usage. Try again." }),
            }),
          ),
        ),
      ClickedDisconnect: ($) =>
        $.evolve({ notice: null }).run(
          DisconnectCloudflareCost.make({}).pipe(
            Command.match({
              onSuccess: () => Message.Done({ error: null }),
              onFailure: () => Message.Done({ error: "Could not disconnect. Try again." }),
            }),
          ),
        ),
      Done: ($, { error }) =>
        error === null ? $.evolve({ token: "", notice: null }) : $.evolve({ notice: error }),
    },
    view: (h, model) => {
      const connecting = h.isRunning(ConnectCloudflareCost);
      const refreshing = h.isRunning(RefreshCloudflareCost);

      const form = h.form
        .class("github-form")
        .on("submit", Message.Submitted(), { preventDefault: true })
        .children(
          h.p
            .class("setting-sub")
            .children(
              "See what this Farstep's containers, Workers and storage cost. Create a token in the account Farstep runs in, then paste it here. It can only read usage numbers. If you connect that account in Settings > Tools for deploys, you do not need this one.",
            ),
          h.div.class("button-row").children(
            h.a
              .class("button")
              .attr("href", CLOUDFLARE_USAGE_TOKEN_URL)
              .attr("target", "_blank")
              .attr("rel", "noreferrer")
              .children("Create a token on Cloudflare", icon(h, "external", 14)),
          ),
          h.label.class("field").children(
            h.span.class("field-label small").children("API token"),
            h.input
              .class("mono")
              .attr("type", "password")
              .attr("autocomplete", "off")
              .attr("aria-label", "Cloudflare usage token")
              .value(model.token)
              .on("input", ({ value }) => Message.ChangedToken({ value })),
          ),
          h.div.class("button-row").children(
            h.button
              .class("button button-primary")
              .attr("type", "submit")
              .disabled(connecting)
              .children(connecting ? "Checking" : "Connect"),
          ),
        );

      const report = ({ report: value, problem, installed }: CloudflareCost) => {
        if (value === null) return h.p.class("bad").children(problem ?? "No usage yet.");

        const products = byProduct(value.lines);
        const total = products.reduce((sum, { costUsd }) => sum + costUsd, 0);
        const checked = ago(value.checkedAt, Date.now());
        const others = value.others ?? [];
        const more = others.slice(OTHERS_SHOWN);

        const rest = {
          name: `${more.length} more`,
          product: "",
          costUsd: more.reduce((sum, { costUsd }) => sum + costUsd, 0),
        };

        return h.div.children(
          h.div
            .class("plan-balance")
            .children(
              h.span.class("plan-balance-value").children(money(total)),
              h.span.children(
                ` since ${dayName(value.from)}, plus the $${WORKERS_PLAN_USD} a month Workers plan`,
              ),
            ),
          products.length === 0
            ? h.p.class("plan-note").children("Cloudflare shows no usage for this Farstep yet.")
            : h.table.class("usage-table").children(
                h.thead.children(
                  h.tr.children(
                    h.th.children("Resource"),
                    h.th.class("num").children("Used"),
                    h.th.class("num usage-wide").children("Whole account"),
                    h.th.class("num usage-wide").children("Included"),
                    h.th.class("num").children("Cost"),
                  ),
                ),
                h.tbody.children(
                  products.flatMap(({ product, items, costUsd }) => [
                    h.tr
                      .key(product)
                      .class("usage-group")
                      .children(
                        h.td.attr("colspan", "2").children(product),
                        h.td.class("usage-wide").attr("colspan", "2"),
                        h.td.class("num").children(money(costUsd)),
                      ),
                    ...items.map((line) =>
                      h.tr
                        .key(line.id)
                        .children(
                          h.td.children(line.label),
                          h.td.class("num").children(`${amount(line.used)} ${line.unit}`),
                          h.td.class("num usage-wide").children(amount(line.accountUsed)),
                          h.td.class("num usage-wide").children(amount(line.included)),
                          h.td.class("num").children(money(line.costUsd)),
                        ),
                    ),
                  ]),
                ),
              ),
          h.p
            .class("plan-note usage-cost-note")
            .children(
              "Usage is measured by Cloudflare. Cost is an estimate at list prices: the included amounts are shared by the whole account, and Farstep gets its part of what is above them. Not counted: model calls, browser pages, logs, email and the Workers that agents' programs start.",
            ),
          others.length === 0
            ? null
            : h.table
                .class("usage-table")
                .children(
                  h.thead.children(
                    h.tr.children(
                      h.th.children("Also in this account"),
                      h.th.class("num").children("Mostly for"),
                      h.th.class("num").children("Cost"),
                    ),
                  ),
                  h.tbody.children(
                    [...others.slice(0, OTHERS_SHOWN), ...(more.length === 0 ? [] : [rest])].map(
                      (other) =>
                        h.tr
                          .key(other.name)
                          .children(
                            h.td.children(other.name),
                            h.td.class("num").children(other.product),
                            h.td.class("num").children(money(other.costUsd)),
                          ),
                    ),
                  ),
                ),
          problem === null
            ? null
            : h.p.class("bad").attr("role", "alert").children(`Not updated. ${problem}`),
          h.p.class("plan-note usage-cost-note").children(
            checked === "now" ? "Checked just now. " : `Checked ${checked} ago. `,
            // The installer's token is part of the deployment.
            installed
              ? null
              : h.button
                  .class("button button-quiet button-small")
                  .attr("type", "button")
                  .disabled(h.isRunning(DisconnectCloudflareCost))
                  .on("click", Message.ClickedDisconnect())
                  .children("Disconnect"),
          ),
        );
      };

      const cost = AsyncResult.getOrElse(h.queries.cost, () => null);

      return h.div.class("setting").children(
        h.div.class("plan-section-head").children(
          h.h2.class("setting-title").children("Cloudflare"),
          cost?.connected === true
            ? h.button
                .class("button button-quiet")
                .attr("type", "button")
                .disabled(refreshing)
                .on("click", Message.ClickedRefresh())
                .children(refreshing ? "Checking…" : "Check now")
            : null,
        ),
        AsyncResult.match(lastGood(h.queries.cost), {
          onInitial: () => h.p.class("plan-note").children("Loading"),
          onFailure: (failure) => loadFailed(h, failure, "The Cloudflare cost did not load"),
          onSuccess: ({ value }) => (value.connected ? report(value) : form),
        }),
        model.notice === null
          ? null
          : h.p.class("bad").attr("role", "alert").children(model.notice),
      );
    },
  })
  .pipe(
    Component.provide([
      GetCloudflareCost.layer,
      RefreshCloudflareCost.layer,
      ConnectCloudflareCost.layer,
      DisconnectCloudflareCost.layer,
    ]),
  );
