import { cssVariables, font } from "@farstep/design/Tokens";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Router } from "effect/ui";
import { BrowserHost, BrowserRouter } from "effect/ui/html";
import { App } from "./App.ts";
import { ApiClient } from "./client/ApiClient.ts";
import * as Kept from "./client/Kept.ts";
import { migrateStorage } from "./client/LegacyStorage.ts";
import { watchInputKind } from "./client/InputKind.ts";
import { loadServedUrl, lockFrames } from "./client/Session.ts";
import { applySizes } from "./client/Sizes.ts";
import { watchTextBoxes } from "./client/TextBoxes.ts";
import { applyTheme, theme } from "./client/Theme.ts";
import { clearOnClose } from "./client/Waiting.ts";
import { loadRest } from "./components/Lazy.ts";
import { AppRoute } from "./routes.ts";
import "./styles.css";

applyTheme(theme());

migrateStorage();

applySizes();

watchInputKind();

watchTextBoxes();

clearOnClose();

const tokens = document.createElement("style");

tokens.textContent = cssVariables();

document.head.appendChild(tokens);

const fonts = document.createElement("link");

fonts.rel = "stylesheet";

fonts.href = font.href;

document.head.appendChild(fonts);

const root = document.getElementById("root");

if (root !== null) {
  const app = BrowserHost.mount(App, Router.props(AppRoute), root).pipe(
    Layer.provide([BrowserRouter.layer({ routes: AppRoute }), ApiClient.layer, Kept.layer]),
    Layer.launch,
  );

  Effect.runFork(loadServedUrl.pipe(Effect.andThen(Effect.sync(lockFrames)), Effect.andThen(app)));
}

void loadRest();

if ("serviceWorker" in navigator && import.meta.env.PROD) {
  void navigator.serviceWorker.register("/sw.js");
}
