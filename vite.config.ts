import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  define: {
    "import.meta.env.KC_VERSION": JSON.stringify(
      process.env.npm_package_version || "dev",
    ),
  },
  plugins: [react()],
  server: {
    host: "127.0.0.1",
    port: 4310,
  },
});
