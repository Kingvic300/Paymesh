// Builds the site and the relayer into .vercel/output, the folder Vercel deploys as it is.
// https://vercel.com/docs/build-output-api
import { cpSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const root = fileURLToPath(new URL("..", import.meta.url));
// Vercel looks for the result in the project's Root Directory, which is where it runs this: the repository or web/.
const output = `${process.cwd()}/.vercel/output`;
const api = `${output}/functions/api.func`;
const json = (path, value) => writeFileSync(path, JSON.stringify(value, null, 2));

rmSync(output, { recursive: true, force: true });
mkdirSync(api, { recursive: true });

// The API is served from the same address as the site, so the browser needs no other URL.
process.env.VITE_CLUSTER = "devnet";
process.env.VITE_RELAYER_URL ||= "same-origin";
// Vite is called directly: `pnpm run` may first decide that the packages need installing again, and fail there.
const web = `${root}web`;
const { build: buildSite } = await import(pathToFileURL(createRequire(`${web}/package.json`).resolve("vite")).href);
process.chdir(web);
await buildSite({ root: web });
cpSync(`${web}/dist`, `${output}/static`, { recursive: true });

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
