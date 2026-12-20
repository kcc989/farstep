import { ProjectId } from "@farstep/contract/Ids";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { Command } from "effect/ui";
import { ApiClient } from "./ApiClient.ts";
import { CustomizationsTag, FilesTag } from "./Rpc.ts";
import * as Session from "./Session.ts";

export const SETTINGS_PATH = ".claude/settings.json";

const settingsUrl = (projectId: string) =>
  `${Session.apiUrl()}/files/${encodeURIComponent(projectId)}/.claude/settings.json`;

/** The project's `.claude/settings.json` text; `{}` when there is none yet. */
const readSettings = (projectId: string) =>
  Effect.gen(function* () {
    const response = yield* Effect.tryPromise(() =>
      fetch(settingsUrl(projectId), {
        headers: Session.apiHeaders(),
      }),
    ).pipe(Effect.mapError(() => "settings.json could not be read."));

    if (response.status === 404) return "{}";

    if (!response.ok)
      return yield* Effect.fail(`settings.json could not be read (${response.status}).`);

    return yield* Effect.tryPromise(() => response.text()).pipe(
      Effect.mapError(() => "settings.json could not be read."),
    );
  });

export const SettingsResult = Schema.Struct({
  ok: Schema.Boolean,
  text: Schema.String,
  error: Schema.NullOr(Schema.String),
});

export type SettingsResult = typeof SettingsResult.Type;

const result = (effect: Effect.Effect<string, string>) =>
  effect.pipe(
    Effect.match({
      onSuccess: (text): SettingsResult => ({ ok: true, text, error: null }),
      onFailure: (error): SettingsResult => ({ ok: false, text: "", error }),
    }),
  );

/** Load `.claude/settings.json` for the editor. */
export class ReadSettings extends Command.Service<ReadSettings>()("farstep/ReadSettings", {
  args: { projectId: Schema.String },
  success: SettingsResult,
}) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ projectId }) => result(readSettings(projectId))),
  );
}

const decodeObject = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.JsonObject));

/** A member of the settings object that is itself an object, or a new one. */
const objectAt = (json: Schema.JsonObject, key: string) =>
  Option.getOrElse(Schema.decodeUnknownOption(Schema.JsonObject)(json[key]), () => ({}));

/**
 * Change `.claude/settings.json`: `text` replaces it, or `plugin` adds a plugin
 * (`name@marketplace`, with the marketplace's source) or removes one.
 */
export class SaveSettings extends Command.Service<SaveSettings>()("farstep/SaveSettings", {
  args: {
    projectId: Schema.String,
    text: Schema.NullOr(Schema.String),
    plugin: Schema.NullOr(
      Schema.Struct({ id: Schema.String, source: Schema.String, remove: Schema.Boolean }),
    ),
  },
  success: SettingsResult,
  invalidates: () => [CustomizationsTag, FilesTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* ApiClient;

      return ({ projectId, text, plugin }) =>
        result(
          Effect.gen(function* () {
            const current = text ?? (yield* readSettings(projectId));

            const parsed = decodeObject(current);

            if (Option.isNone(parsed))
              return yield* Effect.fail("settings.json must be a JSON object.");

            const json = { ...parsed.value };

            if (plugin !== null) {
              const marketplace = plugin.id.split("@")[1] ?? "";
              const enabled = { ...objectAt(json, "enabledPlugins") };
              const known = { ...objectAt(json, "extraKnownMarketplaces") };

              if (plugin.remove) {
                delete enabled[plugin.id];
              } else {
                enabled[plugin.id] = true;

                if (plugin.source !== "") {
                  const source = /^[\w.-]+\/[\w.-]+$/.test(plugin.source)
                    ? { source: "github", repo: plugin.source }
                    : { source: "git", url: plugin.source };

                  known[marketplace] = { source };
                }
              }

              json["enabledPlugins"] = enabled;
              json["extraKnownMarketplaces"] = known;
            }

            const next = `${JSON.stringify(json, null, 2)}\n`;

            yield* client
              .WriteTextFile({
                projectId: ProjectId.make(projectId),
                path: SETTINGS_PATH,
                content: next,
              })
              .pipe(Effect.mapError(() => "settings.json was not saved."));

            return next;
          }),
        );
    }),
  );
}
