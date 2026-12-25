// Builds the site and the relayer into .vercel/output, the folder Vercel deploys as it is.
// https://vercel.com/docs/build-output-api
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("..", import.meta.url));
const output = `${root}.vercel/output`;
const api = `${output}/functions/api.func`;
const json = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2));

rmSync(output, { recursive: true, force: true });
mkdirSync(api, { recursive: true });

// The API is served from the same address as the site, so the browser needs no other URL.
const env = { ...process.env, VITE_CLUSTER: "devnet", VITE_RELAYER_URL: process.env.VITE_RELAYER_URL || "same-origin" };
const web = spawnSync("pnpm", ["--filter", "@paymesh/web", "build"], { cwd: root, env, stdio: "inherit" });
if (web.status !== 0) process.exit(web.status ?? 1);
cpSync(`${root}web/dist`, `${output}/static`, { recursive: true });

await build({
  entryPoints: [`${root}relayer/src/vercel.ts`],
  outfile: `${api}/index.mjs`,
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  legalComments: "none",
  // Some dependencies are CommonJS and call require for Node's own modules.
  banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' },
});
json(`${api}/.vc-config.json`, {
  runtime: "nodejs22.x",
  handler: "index.mjs",
  launcherType: "Nodejs",
  shouldAddHelpers: false,
  supportsResponseStreaming: true,
  // A reader who closes the page stops the reply, and pays only for what was written.
  supportsCancellation: true,
  maxDuration: 300,
});

json(`${output}/config.json`, {
  version: 3,
  routes: [
    { src: "/assets/(.*)", headers: { "Cache-Control": "public, max-age=31536000, immutable" }, continue: true },
    { src: "/(health|v1/.*|api/cron)", dest: "/api" },
    { handle: "filesystem" },
  ],
});
console.log("built .vercel/output");
