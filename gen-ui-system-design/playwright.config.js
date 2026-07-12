import { defineConfig } from "@playwright/test";

// Two stacks: one over the payment fixture (scan + chat), one over the runnable
// fixture (run with tracing + design agent). Tests navigate by absolute URL.
export default defineConfig({
  testDir: "./tests/e2e",
  timeout: 60000,
  use: {
    baseURL: "http://127.0.0.1:5181",
    trace: "retain-on-failure",
  },
  webServer: [
    {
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
    {
      command: "npm run codeflow -- tests/fixtures/runnable-ts --no-open --port 5182 --api-port 4012",
      url: "http://127.0.0.1:5182/",
      reuseExistingServer: false,
      timeout: 30000,
      env: {
        GEMINI_API_KEY: "",
        VITE_SUPABASE_URL: "",
        VITE_SUPABASE_ANON_KEY: "",
      },
    },
  ],
});
