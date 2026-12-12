/**
 * The Cloudflare side as code: the edge executor and web Workers (with their
 * Durable Objects, Hyperdrive, VPC egress, service, email, AI and memory
 * bindings, crons, custom domain and secrets) for the `development` and
 * `production` stages, and the development realtime Worker.
 *
 * Code is built by the existing pipeline, not by Alchemy, and uploaded
 * byte-for-byte (`bundle: false`, Wrangler's no_bundle module rules):
 * - edge: `wrangler deploy --dry-run --outdir .ytimesy/edge-upload`, the exact
 *   files wrangler itself would upload (scripts/build-edge-executor.ts, then
 *   wrangler's bundling with quickjs.wasm as a compiled module);
 * - web: `vite build` (dist/server, whose generated wrangler.json is read
 *   here for the plain variables the build bakes in, and dist/client).
 *
 * Secrets come from the deploy script in a private file
 * (YTIMESY_INFRA_SECRETS_FILE, `{ edge: {...}, web: {...} }`), and go up with
 * the code as one version per Worker, as the wrangler deploy did. Secrets set
 * outside Alchemy are never deleted.
 *
 * With YTIMESY_WORKSPACE_HOST_TUNNELS=true (off by default, so the plan is
 * otherwise unchanged) it also holds the workspace hosts' 10 Cloudflare
 * Tunnels (one per host slot, host-<n>-ws.ytimesy.com or
 * host-<n>-ws-dev.ytimesy.com), their DNS routes, and a Tunnel Read token
 * the edge uses to hand a slot's connector token to the host that enrolls
 * for it (src/server/edge/workspace-host-worker.ts).
 *
 * Run only through scripts/infra.ts.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Output from "alchemy/Output";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { cloudflareStage, type InfraStage } from "./src/stages.ts";
import { EDGE_COMPATIBILITY } from "./src/edge-compatibility.ts";
import { stackState } from "./src/state.ts";
import {
	workspaceHostIngress,
	workspaceHostTunnelSlots,
	workspaceHostTunnelsEnabled,
} from "./src/workspace-host-tunnels.ts";
import { WEB_PLACEMENT } from "./src/web-placement.ts";

const repository = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const path = (relative: string) => join(repository, relative);

const stage: InfraStage = cloudflareStage(process.env.ALCHEMY_STAGE);
const settings = {
	development: {
		edge: "ytimesy-edge-executor-development",
		web: "ytimesy-web-development",
		hyperdrive: "ytimesy-development-postgres",
		memory: "ytimesy-memory-development",
		diagnostics: "ytimesy-diagnostics-development",
		edgeDomain: undefined,
		edgeWorkersDev: true,
	},
	production: {
		edge: "ytimesy-edge-executor-production",
		web: "ytimesy-web-production",
		hyperdrive: "ytimesy-production-postgres",
		memory: "ytimesy-memory-production",
		diagnostics: "ytimesy-diagnostics-production",
		edgeDomain: "edge.ytimesy.com",
		edgeWorkersDev: false,
	},
}[stage];

/** The secrets for one Worker, as Cloudflare secret_text bindings. */
function secretsFor(worker: "edge" | "web"): Record<string, Redacted.Redacted<string>> {
	const file = process.env.YTIMESY_INFRA_SECRETS_FILE;
	if (!file) return {};
	const all = JSON.parse(readFileSync(file, "utf8")) as Record<string, Record<string, string>>;
	return Object.fromEntries(
		Object.entries(all[worker] ?? {}).map(([name, value]) => [name, Redacted.make(value)]),
	);
}

/** The plain variables the web build baked into dist/server/wrangler.json. */
function webBuildVars(): Record<string, string> {
	const generated = path("dist/server/wrangler.json");
	if (!existsSync(generated)) throw new Error("Build the web first (vite build): dist/server/wrangler.json is missing.");
	const config = JSON.parse(readFileSync(generated, "utf8")) as {
		name: string;
		vars?: Record<string, unknown>;
	};
	if (config.name !== settings.web)
		throw new Error(`dist/server was built for ${config.name}, not ${settings.web} (set CLOUDFLARE_ENV for the build).`);
	return Object.fromEntries(Object.entries(config.vars ?? {}).map(([name, value]) => [name, String(value)]));
}

/** The edge entry wrangler's dry run wrote (refuses a missing or stale one). */
function edgeEntry(): string {
	const entry = path(".ytimesy/edge-upload/edge-executor.js");
	if (!existsSync(entry))
		throw new Error("Bundle the edge first: wrangler deploy --dry-run --outdir .ytimesy/edge-upload (scripts/infra.ts does).");
	return entry;
}

/**
 * The workspace host slots' tunnels and DNS routes, and the edge's bindings
 * for them: WORKSPACE_HOST_TUNNELS (slot, tunnel id, hostname; plain JSON)
 * and WORKSPACE_HOST_TUNNEL_API_TOKEN (Cloudflare Tunnel Read only).
 */
const workspaceHostTunnels = Effect.gen(function* () {
	const { accountId } = yield* yield* Cloudflare.CloudflareEnvironment;
	const zone = Cloudflare.Zone.Zone.lookup({ name: "ytimesy.com" });
	const slots = [];
	const tokens: Record<string, Output.Output<Redacted.Redacted<string>>> = {};
	for (const slot of workspaceHostTunnelSlots(stage)) {
		const tunnel = yield* Cloudflare.Tunnel.Tunnel(`WorkspaceHostTunnel${slot.slot}`, {
			name: slot.name,
			ingress: workspaceHostIngress(slot.hostname),
		}).pipe(RemovalPolicy.protect());
		yield* Cloudflare.DNS.Record(`WorkspaceHostRoute${slot.slot}`, {
			zoneId: zone.zoneId,
			name: slot.hostname,
			type: "CNAME",
			content: Output.interpolate`${tunnel.tunnelId}.cfargotunnel.com`,
			proxied: true,
			comment: `ytimesy workspace host slot ${slot.slot}`,
		}).pipe(RemovalPolicy.protect());
		slots.push(Output.map(tunnel.tunnelId, (tunnelId) => ({ slot: slot.slot, tunnelId, hostname: slot.hostname })));
		// The tunnel's connector token, bound for the edge to hand to the host that holds this slot.
		// (A Tunnel Read token cannot fetch it: Cloudflare answers 401.)
		tokens[`WORKSPACE_HOST_TUNNEL_TOKEN_${slot.slot}`] = tunnel.token;
	}
	const reader = yield* Cloudflare.ApiToken.AccountApiToken("WorkspaceHostTunnelRead", {
		name: `ytimesy-workspace-host-tunnel-read-${stage}`,
		policies: [
			{
				effect: "allow",
				permissionGroups: ["Cloudflare Tunnel Read"],
				resources: { [`com.cloudflare.api.account.${accountId}`]: "*" },
			},
		],
	}).pipe(RemovalPolicy.protect());
	return {
		WORKSPACE_HOST_TUNNELS: Output.map(Output.all(...slots), (all) => JSON.stringify({ accountId, slots: all })),
		WORKSPACE_HOST_TUNNEL_API_TOKEN: reader.value,
		...tokens,
	};
});

const compatibility = { date: "2026-10-08", flags: ["nodejs_compat"] };
const codexEgress = { type: "vpc_network", networkId: "cf1:network" } as const;

export default Alchemy.Stack(
	"ytimesy-cloudflare",
	{ providers: Cloudflare.providers(), state: stackState() },
	Effect.gen(function* () {
		// Created outside the stack (the origin password is write-only):
		// looked up by name, never created, updated or deleted.
		const hyperdrive = Cloudflare.Hyperdrive.Connection.lookup({ name: settings.hyperdrive });
		const memory = yield* Cloudflare.Artifacts.Namespace("Memory", { namespace: settings.memory });
		const email = yield* Cloudflare.Email.SendEmail("Email", {
			allowedSenderAddresses: ["noreply@ytimesy.com"],
		});
		// Crash and error diagnostics (docs/diagnostics.md): issues in D1 (the
		// migrations folder is applied on deploy), minidumps and source maps in R2
		// (minidumps expire after 30 days; source maps are kept).
		const diagnosticsDb = yield* Cloudflare.D1.Database("Diagnostics", {
			name: settings.diagnostics,
			migrations: path("d1/diagnostics/migrations"),
		}).pipe(RemovalPolicy.protect());
		const diagnosticsBucket = yield* Cloudflare.R2.Bucket("DiagnosticsBucket", {
			name: settings.diagnostics,
			lifecycleRules: [
				{
					id: "expire-minidumps",
					prefix: "minidumps/",
					deleteObjectsTransition: {
						condition: { type: "Age", maxAge: 60 * 60 * 24 * 30 },
					},
				},
				{
					id: "abort-stale-uploads",
					abortMultipartUploadsTransition: {
						condition: { type: "Age", maxAge: 60 * 60 * 24 * 7 },
					},
				},
			],
		}).pipe(RemovalPolicy.protect());
		const hostTunnels = workspaceHostTunnelsEnabled(process.env) ? yield* workspaceHostTunnels : {};

		const edge = yield* Cloudflare.Worker("Edge", {
			name: settings.edge,
			main: edgeEntry(),
			bundle: false,
			compatibility: EDGE_COMPATIBILITY,
			observability: { enabled: true, traces: { enabled: true } },
			crons: ["* * * * *"],
			// A busy chat object moves to new code once idle, up to one step's
			// budget later (wrangler.edge-executor.jsonc).
			codeUpdateStrategy: { mode: "deferred", maxDelay: "15 minutes" },
			workersDev: settings.edgeWorkersDev,
			...(settings.edgeDomain ? { domain: settings.edgeDomain } : {}),
			env: {
				MODEL_CONVERSATIONS: Cloudflare.Workers.DurableObject("ModelConversation"),
				BACKGROUND_JOBS: Cloudflare.Workers.DurableObject("BackgroundJobRunner"),
				PROJECT_ENVIRONMENTS: Cloudflare.Workers.DurableObject("ProjectEnvironment"),
				USER_HUBS: Cloudflare.Workers.DurableObject("UserHub"),
				Y_SQUARED_CREWS: Cloudflare.Workers.DurableObject("YSquaredCrew"),
				// Each computer's standing connection and the web's live reads of its chats.
				DEVICE_HUBS: Cloudflare.Workers.DurableObject("DeviceHub"),
				HYPERDRIVE: hyperdrive,
				CODEX_EGRESS: codexEgress,
				EMAIL: email,
				ARTIFACTS: memory,
				DIAGNOSTICS_DB: diagnosticsDb,
				AI: Cloudflare.Workers.AI(),
				...hostTunnels,
				...secretsFor("edge"),
			},
		}).pipe(RemovalPolicy.protect());

		const web = yield* Cloudflare.Worker("Web", {
			name: settings.web,
			main: path("dist/server/index.js"),
			bundle: false,
			assets: path("dist/client"),
			compatibility,
			observability: { enabled: true },
			placement: WEB_PLACEMENT[stage],
			// Not public until launch: no workers.dev URL and no preview URLs.
			// No `domain`: the public app route stays unmanaged here (the deploy
			// script's YTIMESY_GO_LIVE gate owns it), and omitting it never
			// detaches it.
			workersDev: false,
			env: {
				HYPERDRIVE: hyperdrive,
				CODEX_EGRESS: codexEgress,
				EMAIL: email,
				ARTIFACTS: memory,
				DIAGNOSTICS_DB: diagnosticsDb,
				DIAGNOSTICS_BUCKET: diagnosticsBucket,
				...webBuildVars(),
				...secretsFor("web"),
			},
		}).pipe(RemovalPolicy.protect());

		// Bind by the declared script name so Web can be read before Edge is
		// applied, without looking up a Worker already managed by this stack.
		yield* web.bind`EXECUTOR`({
			bindings: [{ type: "service", name: "EXECUTOR", service: settings.edge }],
		});

		if (stage === "development") {
			yield* Cloudflare.Worker("Realtime", {
				name: "ytimesy-realtime-development",
				main: path("src/realtime/worker.ts"),
				compatibility: { date: "2026-10-01" },
				observability: { enabled: true },
				workersDev: true,
				env: { CONVERSATIONS: Cloudflare.Workers.DurableObject("ConversationRoom") },
			}).pipe(RemovalPolicy.protect());
		}

		return { edge: edge.workerName, web: web.workerName };
	}),
);