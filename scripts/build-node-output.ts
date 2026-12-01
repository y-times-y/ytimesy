// Lays the Node origin build out as `.output/` after `YTIMESY_TARGET=node vite build`:
//   .output/public/          built client files (served with long cache headers)
//   .output/server/app/      the server bundle (TanStack Start server entry + origin)
//   .output/server/index.mjs the launcher: `node .output/server/index.mjs`
// The bundle imports its npm dependencies from node_modules, so run it in the
// checkout, or next to a `pnpm install --prod` of the same lockfile.
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const dist = resolve(root, "dist");
const output = resolve(root, ".output");
if (!existsSync(resolve(dist, "server/server-node.js")))
	throw new Error("Run `YTIMESY_TARGET=node vite build` first.");

rmSync(output, { recursive: true, force: true });
mkdirSync(resolve(output, "server"), { recursive: true });
cpSync(resolve(dist, "client"), resolve(output, "public"), { recursive: true });
// Cloudflare's header rules file is not content.
rmSync(resolve(output, "public/_headers"), { force: true });
cpSync(resolve(dist, "server"), resolve(output, "server/app"), {
	recursive: true,
});
writeFileSync(
	resolve(output, "server/index.mjs"),
	`// Launcher of the ytimesy Node origin. Configuration is the environment
// (docs/web-node-origin.md); static files come from ../public.
import { fileURLToPath } from "node:url";
import { startNodeOrigin } from "./app/server-node.js";

const origin = await startNodeOrigin({
	YTIMESY_PUBLIC_DIR: fileURLToPath(new URL("../public", import.meta.url)),
	...process.env,
});
console.info("ytimesy origin listening", { port: origin.port });

let stopping = false;
const stop = (signal) => {
	if (stopping) return;
	stopping = true;
	console.info("ytimesy origin stopping", { signal });
	origin.close().then(
		() => process.exit(0),
		(error) => {
			console.error("ytimesy origin did not stop cleanly", { error: String(error) });
			process.exit(1);
		},
	);
};
process.on("SIGTERM", () => stop("SIGTERM"));
process.on("SIGINT", () => stop("SIGINT"));
`,
);
console.info("Node origin written to .output/");
