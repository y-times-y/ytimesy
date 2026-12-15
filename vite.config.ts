import { resolve } from "node:path";
import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { defineConfig, loadEnv, type Plugin } from "vite";
import { inlineGuestPrograms } from "./scripts/guest-program-assets.ts";
import { assertProductionBuildAnalytics } from "./scripts/production-settings.ts";
import {
	ALLOW_UNVERIFIED_SOURCE_VARIABLE,
	productionBuildSourceProblem,
	readBuildSource,
} from "./scripts/production-source.ts";
import { terminalWebsocketPlugin } from "./src/server/terminal-vite-plugin.ts";

/** Production bundles cannot read guest programs from the checkout at runtime. */
function guestProgramAssets(): Plugin {
	return {
		name: "ytimesy-guest-program-assets",
		apply: "build",
		enforce: "pre",
		async transform(code, id) {
			const path = id.split("?")[0];
			if (!path.endsWith(".ts")) return null;
			const inlined = await inlineGuestPrograms(path, code);
			return inlined === null ? null : { code: inlined, map: null };
		},
	};
}

/**
 * The Freestyle SDK opens VM terminals with the `ws` package; on Workers it uses
 * the runtime's WebSocket through the same adapter the edge executor bundles.
 */
function workerWebSockets(): Plugin {
	return {
		name: "ytimesy-worker-websockets",
		enforce: "pre",
		resolveId(source, importer) {
			if (source === "ws" && importer?.includes("/freestyle/"))
				return resolve("src/server/edge/freestyle-websocket.ts");
			return null;
		},
	};
}

/** Fails a production web build that would ship without browser analytics. */
function productionAnalyticsGuard(): Plugin {
	return {
		name: "ytimesy-production-analytics-guard",
		apply: "build",
		config(_, { mode }) {
			assertProductionBuildAnalytics({
				...loadEnv(mode, process.cwd(), "VITE_"),
				...process.env,
			});
		},
	};
}

/**
 * Fails a production web build whose checkout lacks origin/main. Every web
 * deploy ships this build's output, so the check holds for hand-rolled deploy
 * scripts too, not only scripts/deploy-production.ts.
 */
function productionSourceGuard(): Plugin {
	return {
		name: "ytimesy-production-source-guard",
		apply: "build",
		config() {
			if (!cloudflareTarget || process.env.CLOUDFLARE_ENV !== "production")
				return;
			if (process.env[ALLOW_UNVERIFIED_SOURCE_VARIABLE] === "1") {
				console.warn(
					`${ALLOW_UNVERIFIED_SOURCE_VARIABLE}=1: building production without checking it contains origin/main.`,
				);
				return;
			}
			const problem = productionBuildSourceProblem(readBuildSource());
			if (problem) throw new Error(problem);
		},
	};
}

/**
 * Bakes the build id (src/lib/build-id.ts) into the page and the web Worker
 * alike: the production deploy passes YTIMESY_BUILD_ID, other builds get a
 * fresh one, and the dev server stays "development".
 */
function buildIdentity(): Plugin {
	// One id for the whole build: the page and the Worker are built from
	// separate loads of this config, and an id made per load differed between
	// them, so every local build showed "ytimesy just updated" over the
	// composer. The first load keeps it for the rest of the process.
	process.env.YTIMESY_LOCAL_BUILD_ID ??= `local-${Date.now().toString(36)}`;
	const local = process.env.YTIMESY_LOCAL_BUILD_ID;
	return {
		name: "ytimesy-build-identity",
		config(_, { command }) {
			const id =
				process.env.YTIMESY_BUILD_ID || (command === "build" ? local : "");
			return { define: { __YTIMESY_BUILD_ID__: JSON.stringify(id) } };
		},
	};
}

// The local dev server runs on Node; YTIMESY_TARGET=cloudflare builds the web Worker;
// YTIMESY_TARGET=node builds the plain Node origin (src/server/node/).
const cloudflareTarget = process.env.YTIMESY_TARGET === "cloudflare";
const nodeBuildTarget = process.env.YTIMESY_TARGET === "node";

/**
 * Node origin build: Workers-only module specifiers the web code reaches are
 * mapped to Node replacements here, once, so no source file branches on the
 * platform. `cloudflare:workers` is deliberately not mapped: it must not be
 * reachable (tests/node-origin-imports.test.ts).
 */
function nodeTarget(): Plugin {
	const replacements: Record<string, string> = {
		"cloudflare:sockets": resolve("src/server/node/cloudflare-sockets.ts"),
	};
	return {
		name: "ytimesy-node-target",
		enforce: "pre",
		resolveId(source) {
			return replacements[source] ?? null;
		},
	};
}

const config = defineConfig({
	resolve: { tsconfigPaths: true },
	// The code-highlighting worker loads Shiki grammars on demand (dynamic imports).
	worker: { format: "es" },
	plugins: [
		...(cloudflareTarget
			? [
					cloudflare({
						viteEnvironment: { name: "ssr" },
						configPath:
							process.env.YTIMESY_WRANGLER_CONFIG ?? "wrangler.web.jsonc",
					}),
					workerWebSockets(),
				]
			: []),
		...(nodeBuildTarget ? [nodeTarget()] : []),
		tanstackStart(
			nodeBuildTarget ? { server: { entry: "./server-node.ts" } } : undefined,
		),
		viteReact(),
		tailwindcss(),
		terminalWebsocketPlugin(),
		guestProgramAssets(),
		productionAnalyticsGuard(),
		productionSourceGuard(),
		buildIdentity(),
	],
});

export default config;
