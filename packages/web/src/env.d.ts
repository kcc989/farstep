interface ImportMetaEnv {
  /** The Api Worker's URL, inlined at build time by Alchemy. */
  readonly VITE_API_URL?: string;
  /**
   * The name a deployment had before it was renamed (a repo variable in CI):
   * browser storage keys under `<name>.` move to `farstep.` once.
   */
  readonly VITE_FARSTEP_LEGACY_NAME?: string;
  /** True in a production build. */
  readonly PROD: boolean;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

declare module "*.css";
