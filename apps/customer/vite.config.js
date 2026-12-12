import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";

// Port and API target can be overridden per worktree in apps/customer/.env.local
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "");
  return {
    plugins: [react()],
    server: {
      port: Number(env.UI_PORT ?? 3000),
      strictPort: true,
      proxy: { "/api": env.API_URL ?? "http://localhost:8000" },
    },
  };
});
