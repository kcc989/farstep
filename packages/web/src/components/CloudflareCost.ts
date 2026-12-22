import {
  type CloudflareCost,
  type CloudflareCostLine,
  WORKERS_PLAN_USD,
} from "@farstep/contract/Cloudflare";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { GetCloudflareCost, RefreshCloudflareCost } from "../client/Rpc.ts";
import { AppRoute } from "../routes.ts";
import { ago, money } from "../ui/View.ts";

const Message = UiSchema.TaggedEnum({
  ClickedRefresh: {},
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

const dayName = (day: string) =>
  new Date(`${day}T00:00:00Z`).toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });

/** Usage > Cloudflare: what this Farstep's own resources cost this month. Admins only. */
export const CloudflareCostSection = Html.component({
  name: "CloudflareCostSection",
  model: Schema.Struct({ notice: Schema.NullOr(Schema.String) }),
  message: Message,
  queries: { cost: { query: GetCloudflareCost, args: () => ({ refresh: false }) } },
})
  .make({
    init: () => ({ notice: null }),
    update: {
      ClickedRefresh: ($) =>
        $.evolve({ notice: null }).run(
          RefreshCloudflareCost.make({ refresh: true }).pipe(
            Command.match({
              onSuccess: () => Message.Done({ error: null }),
              onFailure: () => Message.Done({ error: "Could not read the usage. Try again." }),
            }),
          ),
        ),
      Done: ($, { error }) => $.evolve({ notice: error }),
    },
    view: (h, model) => {
      const refreshing = h.isRunning(RefreshCloudflareCost);

      const connect = h.div.children(
        h.p
          .class("setting-sub")
          .children(
            "See what this Farstep's containers, Workers and storage cost. Connect Cloudflare, and allow it to read usage in the account Farstep runs in.",
          ),
        h.div
          .class("button-row")
          .children(
            h.a.class("button").attr("href", AppRoute.Tools.href()).children("Connect in Tools"),
          ),
      );

      const report = ({ report: value, problem }: CloudflareCost) => {
        if (value === null) return h.p.class("bad").children(problem ?? "No usage yet.");

        const products = byProduct(value.lines);
        const total = products.reduce((sum, { costUsd }) => sum + costUsd, 0);
        const checked = ago(value.checkedAt, Date.now());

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
          problem === null
            ? null
            : h.p.class("bad").attr("role", "alert").children(`Not updated. ${problem}`),
          h.p
            .class("plan-note usage-cost-note")
            .children(checked === "now" ? "Checked just now." : `Checked ${checked} ago.`),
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
        AsyncResult.match(h.queries.cost, {
          onInitial: () => h.p.class("plan-note").children("Loading"),
          onFailure: () => h.p.class("bad").children("The Cloudflare cost could not be read."),
          onSuccess: ({ value }) => (value.connected ? report(value) : connect),
        }),
        model.notice === null
          ? null
          : h.p.class("bad").attr("role", "alert").children(model.notice),
      );
    },
  })
  .pipe(Component.provide([GetCloudflareCost.layer, RefreshCloudflareCost.layer]));
