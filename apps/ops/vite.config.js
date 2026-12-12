import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Ops app: http://localhost:3001. All API calls go to the backend on 8000.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 3001,
    strictPort: true,
    proxy: {
      "/api": "http://localhost:8000",
    },
  },
});

