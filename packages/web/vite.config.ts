import { defineConfig } from "vite";

export default defineConfig({
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          // A deploy changes the app and seldom Effect, so Effect keeps its address and stays in
          // the browser cache.
          groups: [{ name: "effect", test: /node_modules[\\/]effect[\\/]/ }],
        },
      },
    },
  },
  optimizeDeps: {
    entries: ["src/entry.ts"],
    include: ["effect", "effect/ui", "effect/ui/html"],
  },
});
