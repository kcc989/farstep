import { type PlanUsage, USAGE_DAYS, type UsageRow } from "@farstep/contract/Usage";
import type { Project } from "@farstep/contract/Project";
import * as Schema from "effect/Schema";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ListPlanUsage, ListProjects, ListUsage, RefreshPlanUsage } from "../client/Rpc.ts";

const Message = UiSchema.TaggedEnum({
  ClickedRefresh: {},
  Refreshed: {},
});

const PROVIDER_NAMES: Record<PlanUsage["provider"], string> = {
  "claude-subscription": "Claude",
  "codex-subscription": "ChatGPT",
  "antigravity-subscription": "Antigravity",
  "openrouter-key": "OpenRouter",
};

/** "in 3h 12m", "in 2d 4h", or "now". */
const resetsIn = (at: number, now: number) => {
  const minutes = Math.max(0, Math.round((at - now) / 60_000));

  if (minutes === 0) return "now";

  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);

  if (days > 0) return `in ${days}d ${hours}h`;

  return hours > 0 ? `in ${hours}h ${minutes % 60}m` : `in ${minutes}m`;
};

const checkedAgo = (at: number, now: number) => {
  const minutes = Math.round((now - at) / 60_000);

  if (minutes < 1) return "Checked just now";

  if (minutes < 60) return `Checked ${minutes} min ago`;

  const hours = Math.round(minutes / 60);

  return hours < 48 ? `Checked ${hours} h ago` : `Checked ${Math.round(hours / 24)} days ago`;
};

const tokens = (value: number) =>
  value >= 1_000_000
    ? `${(value / 1_000_000).toFixed(1)}M`
    : value >= 1000
      ? `${Math.round(value / 1000)}k`
      : String(value);

const dollars = (value: number) => `$${value.toFixed(value >= 100 ? 0 : 2)}`;

interface Total {
  readonly key: string;
  readonly input: number;
  readonly output: number;
  readonly cost: number;
  readonly calls: number;
}

/** Sum rows by a key, largest cost first. */
const totalsBy = (rows: ReadonlyArray<UsageRow>, keyOf: (row: UsageRow) => string) => {
  const sums = new Map<string, Total>();

  for (const row of rows) {
    const key = keyOf(row);
    const sum = sums.get(key) ?? { key, input: 0, output: 0, cost: 0, calls: 0 };

    sums.set(key, {
      key,
      input: sum.input + row.inputTokens + row.cacheReadTokens + row.cacheWriteTokens,
      output: sum.output + row.outputTokens,
      cost: sum.cost + row.costUsd,
      calls: sum.calls + row.calls,
    });
  }

  return [...sums.values()].toSorted((a, b) => b.cost - a.cost);
};

/** The last USAGE_DAYS UTC days, oldest first. */
const daysBack = () =>
  Array.from({ length: USAGE_DAYS }, (_, index) =>
    new Date(Date.now() - (USAGE_DAYS - 1 - index) * 86_400_000).toISOString().slice(0, 10),
  );

/** Settings > Account > Usage: tokens and cost by day, project and model. */
export const UsagePage = Html.component({
  name: "UsagePage",
  model: Schema.Struct({ refreshing: Schema.Boolean }),
  message: Message,
  queries: {
    plans: { query: ListPlanUsage, args: () => ({ refresh: false }) },
    usage: { query: ListUsage, args: () => ({}) },
    projects: { query: ListProjects, args: () => ({}) },
  },
})
  .make({
    init: () => ({ refreshing: false }),
    update: {
      ClickedRefresh: ($) =>
        $.model.refreshing
          ? $
          : $.evolve({ refreshing: true }).run(
              RefreshPlanUsage.make({ refresh: true }).pipe(
                Command.match({
                  onSuccess: () => Message.Refreshed(),
                  onFailure: () => Message.Refreshed(),
                }),
              ),
            ),
      Refreshed: ($) => $.evolve({ refreshing: false }),
    },
    view: (h, model) => {
      const now = Date.now();
      const plans = AsyncResult.getOrElse(h.queries.plans, (): ReadonlyArray<PlanUsage> => []);
      const plansLoading = AsyncResult.isInitial(h.queries.plans);

      const planCard = (plan: PlanUsage) =>
        h.div
          .key(plan.credentialId)
          .class("plan-card")
          .children(
            h.div
              .class("plan-head")
              .children(
                h.span.class("plan-name").children(PROVIDER_NAMES[plan.provider]),
                plan.plan === null ? null : h.span.class("plan-badge").children(plan.plan),
                plan.label === "" || plan.label === PROVIDER_NAMES[plan.provider]
                  ? null
                  : h.span.class("plan-label").children(plan.label),
              ),
            ...plan.windows.map((window) => {
              const left = Math.round(100 - window.usedPercent);

              return h.div
                .key(window.label)
                .class("plan-window")
                .children(
                  h.div
                    .class("plan-window-text")
                    .children(
                      h.span.children(window.label),
                      h.span
                        .class("plan-window-left")
                        .children(
                          `${left}% left${window.resetsAt === null ? "" : ` · resets ${resetsIn(window.resetsAt, now)}`}`,
                        ),
                    ),
                  h.div
                    .class("plan-meter")
                    .attr("role", "meter")
                    .attr("aria-label", `${window.label}: ${left}% left`)
                    .attr("aria-valuemin", "0")
                    .attr("aria-valuemax", "100")
                    .attr("aria-valuenow", String(left))
                    .children(
                      h.div
                        .class(left <= 10 ? "plan-meter-fill low" : "plan-meter-fill")
                        .attr("style", `width: ${Math.max(0, Math.min(100, left))}%`),
                    ),
                );
            }),
            plan.balance === null
              ? null
              : h.div
                  .class("plan-balance")
                  .children(
                    h.span.class("plan-balance-value").children(dollars(plan.balance.remainingUsd)),
                    h.span.children(
                      plan.balance.limitUsd === null
                        ? " left"
                        : ` left of ${dollars(plan.balance.limitUsd)}`,
                    ),
                  ),
            h.p
              .class("plan-note")
              .children(
                [plan.note, plan.checkedAt === null ? null : checkedAgo(plan.checkedAt, now)]
                  .filter((part) => part !== null)
                  .join(" "),
              ),
          );

      const plansSection = h.div.class("setting").children(
        h.div.class("plan-section-head").children(
          h.h2.class("setting-title").children("Plans"),
          plans.length === 0
            ? null
            : h.button
                .class("button button-quiet")
                .disabled(model.refreshing)
                .on("click", Message.ClickedRefresh())
                .children(model.refreshing ? "Checking…" : "Check now"),
        ),
        plansLoading
          ? h.p.class("plan-note").children("Checking your plans…")
          : plans.length === 0
            ? h.p
                .class("plan-note")
                .children("Sign in to a plan in Settings > Credentials to see how much is left.")
            : h.div.class("plan-grid").children(plans.map(planCard)),
      );

      const rows = AsyncResult.getOrElse(h.queries.usage, (): ReadonlyArray<UsageRow> => []);
      const projects = AsyncResult.getOrElse(h.queries.projects, (): ReadonlyArray<Project> => []);

      const nameOf = (id: string) => projects.find((project) => project.id === id)?.name ?? id;
      const all = totalsBy(rows, () => "all")[0];
      const byDay = new Map(totalsBy(rows, (row) => row.day).map((total) => [total.key, total]));
      const days = daysBack();
      const peak = Math.max(0.01, ...days.map((day) => byDay.get(day)?.cost ?? 0));

      const table = (title: string, totals: ReadonlyArray<Total>, label: (key: string) => string) =>
        h.div
          .class("setting")
          .children(
            h.h2.class("setting-title").children(title),
            h.table
              .class("usage-table")
              .children(
                h.thead.children(
                  h.tr.children(
                    h.th.children(title === "By project" ? "Project" : "Model"),
                    h.th.class("num").children("Input"),
                    h.th.class("num").children("Output"),
                    h.th.class("num").children("Calls"),
                    h.th.class("num").children("Cost"),
                  ),
                ),
                h.tbody.children(
                  totals.map((total) =>
                    h.tr
                      .key(total.key)
                      .children(
                        h.td.children(label(total.key)),
                        h.td.class("num").children(tokens(total.input)),
                        h.td.class("num").children(tokens(total.output)),
                        h.td.class("num").children(String(total.calls)),
                        h.td.class("num").children(dollars(total.cost)),
                      ),
                  ),
                ),
              ),
          );

      return h.section.class("page settings-page").children(
        h.div
          .class("page-head")
          .children(
            h.div
              .class("page-head-text")
              .children(
                h.h1.class("page-title").children("Usage"),
                h.p
                  .class("page-sub")
                  .children(
                    `How much is left on each plan, then tokens and cost over the last ${USAGE_DAYS} days. For a subscription the cost is what the same calls would cost on the API.`,
                  ),
              ),
          ),
        plansSection,
        h.div.class("usage-tiles").children(
          [
            ["Cost", dollars(all?.cost ?? 0)],
            ["Input tokens", tokens(all?.input ?? 0)],
            ["Output tokens", tokens(all?.output ?? 0)],
            ["Model calls", String(all?.calls ?? 0)],
          ].map(([label = "", value = ""]) =>
            h.div
              .key(label)
              .class("usage-tile")
              .children(
                h.span.class("usage-tile-label").children(label),
                h.span.class("usage-tile-value").children(value),
              ),
          ),
        ),
        h.div.class("setting").children(
          h.h2.class("setting-title").children("Cost per day"),
          h.div
            .class("usage-bars")
            .attr("role", "img")
            .attr("aria-label", `Cost per day for the last ${USAGE_DAYS} days`)
            .children(
              days.map((day) => {
                const cost = byDay.get(day)?.cost ?? 0;

                return h.div
                  .key(day)
                  .class("usage-bar-slot")
                  .attr("title", `${day}: ${dollars(cost)}`)
                  .children(
                    h.div
                      .class("usage-bar")
                      .attr("style", `height: ${Math.max(cost > 0 ? 2 : 0, (cost / peak) * 100)}%`),
                  );
              }),
            ),
          h.div
            .class("usage-axis")
            .children(h.span.children(days[0] ?? ""), h.span.children("Today")),
        ),
        rows.length === 0
          ? h.div
              .class("empty")
              .children(
                h.h2.children("No usage yet"),
                h.p.children("Usage appears here after the first agent turn."),
              )
          : null,
        rows.length === 0
          ? null
          : table(
              "By project",
              totalsBy(rows, (row) => row.projectId),
              nameOf,
            ),
        rows.length === 0
          ? null
          : table(
              "By model",
              totalsBy(rows, (row) => row.model),
              (key) => key,
            ),
      );
    },
  })
  .pipe(
    Component.provide([
      ListPlanUsage.layer,
      RefreshPlanUsage.layer,
      ListUsage.layer,
      ListProjects.layer,
    ]),
  );
