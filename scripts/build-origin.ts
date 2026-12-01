import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

/**
 * Bundles the edge origin process (src/server/origin/main.ts: the box socket,
 * Claude relay and git routes) into one Node ES module,
 * .ytimesy/origin/origin.mjs. npm packages stay external: the release carries
 * the lockfile and the instance installs them for its own architecture, the
 * same node_modules the web server (.output/server) uses.
 */
const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const ORIGIN_BUNDLE = resolve(root, ".ytimesy/origin/origin.mjs");

export async function buildOrigin(): Promise<string> {
	const result = await build({
		entryPoints: [resolve(root, "src/server/origin/main.ts")],
		bundle: true,
		write: false,
		format: "esm",
		platform: "node",
		// The instance's Node (infra/origin/user-data.sh).
		target: "node22",
		packages: "external",
		// The Codex egress tunnel's sockets API, as the web build maps it (vite.config.ts).
		alias: {
			"cloudflare:sockets": resolve(
				root,
				"src/server/node/cloudflare-sockets.ts",
			),
		},
		minify: false,
		keepNames: true,
		legalComments: "none",
		logLevel: "warning",
	});
	const [output] = result.outputFiles;
	await mkdir(dirname(ORIGIN_BUNDLE), { recursive: true });
	await writeFile(ORIGIN_BUNDLE, output.text);
	return ORIGIN_BUNDLE;
}

if (
	process.argv[1] &&
	resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
	console.log(await buildOrigin());
