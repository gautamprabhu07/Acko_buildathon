import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Customer app: http://localhost:3000. All API calls go to the backend on 8000.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 3000,
    strictPort: true,
    proxy: {
      "/api": "http://localhost:8000",
    },
  },
});
