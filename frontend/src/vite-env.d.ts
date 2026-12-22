/// <reference types="vite/client" />

/** Same-origin URL prefix of the self-hosted OCR runtime (vite.config.ts). */
declare const __OCR_BASE__: string;

interface ImportMetaEnv {
  /** App version (vite.config.ts; undefined under vitest). */
  readonly VITE_APP_VERSION?: string;
  /** Short git commit of the build, "" when built outside git. */
  readonly VITE_APP_COMMIT?: string;
}
