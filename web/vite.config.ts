import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// The site's public address, for link previews. Vercel gives its own; set VITE_SITE_URL for any other host.
const host = process.env.VERCEL_PROJECT_PRODUCTION_URL;
process.env.VITE_SITE_URL ||= host ? `https://${host}` : "http://127.0.0.1:5173";

export default defineConfig(({ mode }) => ({
  plugins: [react()],
  // The generated client reads process.env["NODE_ENV"], which Vite does not rewrite on its own.
  define: { "process.env": JSON.stringify({ NODE_ENV: mode }) },
  server: { port: 5173, host: "127.0.0.1" },
}));
