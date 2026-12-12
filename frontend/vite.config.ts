import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const BACKEND = process.env.GRIDWISE_BACKEND || "http://localhost:8088";

export default defineConfig({
  base: "/",
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    proxy: {
      "/api": { target: BACKEND, changeOrigin: true },
      "/assets": { target: BACKEND, changeOrigin: true },
      "/uploads": { target: BACKEND, changeOrigin: true },
      // the classic dashboard and the data explorer are still served by the backend
      "/explorer": { target: BACKEND, changeOrigin: true },
      "/web": { target: BACKEND, changeOrigin: true },
      "/classic": { target: BACKEND, changeOrigin: true },
    },
  },
  // built JS/CSS go under /static: the backend already uses /assets for demo photos
  build: { outDir: "dist", assetsDir: "static", emptyOutDir: true, chunkSizeWarningLimit: 1500 },
});
