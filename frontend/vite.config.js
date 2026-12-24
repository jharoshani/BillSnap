import { defineConfig } from "vite";

export default defineConfig({
  publicDir: "../assets",
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: "http://localhost:8000",
        changeOrigin: true,
        credentials: "include",
      },
    },
  },
});
