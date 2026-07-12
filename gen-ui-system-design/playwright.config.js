import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/e2e",
  timeout: 30000,
  use: {
    baseURL: "http://127.0.0.1:5181",
    trace: "retain-on-failure",
  },
  webServer: {
    command: "npm run codeflow -- tests/fixtures/typescript-payment --no-open --port 5181 --api-port 4011",
    url: "http://127.0.0.1:5181/",
    reuseExistingServer: false,
    timeout: 30000,
    env: {
      // Force the deterministic chat tier; no external LLM calls in tests.
      GEMINI_API_KEY: "",
      // Skip the Supabase probe; tests always run on local storage.
      VITE_SUPABASE_URL: "",
      VITE_SUPABASE_ANON_KEY: "",
    },
  },
});
