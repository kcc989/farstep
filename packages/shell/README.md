# Farstep shell

One Tauri shell for desktop (macOS, Windows, Linux) and mobile (iOS, Android).
It opens a window on the web client build and adds nothing of its own: every
screen, every rule and every request comes from the Effect UI client and the
one RPC contract.

The app needs the Api Worker URL. Build with `VITE_API_URL` set, or enter the
URL on the first screen (it is saved on the device).

## Desktop

- In CI: run the "Desktop apps" workflow with the Api URL; download the bundles.
- Local: `VITE_API_URL=https://… bun run --cwd packages/shell build` (needs Rust).

## Mobile

Native projects are generated on a machine with the platform SDKs:

```sh
cd packages/shell
bun run ios:init        # needs Xcode
VITE_API_URL=https://… bun run ios:build
bun run android:init    # needs Android Studio and the NDK
VITE_API_URL=https://… bun run android:build
```

The web client already handles phone layouts (drawer sidebar, safe areas,
composer above the keyboard).
