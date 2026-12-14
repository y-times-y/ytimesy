// The desktop app on your own account, for using it: your dev database, a
// local web server (127.0.0.1:3000, so GitHub sign-in is the real one from
// .env), the edge's device API in this process (what claims a local chat's
// turns), and the desktop app opened on it. Local chats run on this computer
// with this computer's logins (Claude Code, a ChatGPT plan, keys).
//
//   node --env-file=.env --import tsx scripts/desktop-dev.ts
//
// Needs .env (the development database and OAuth app) and a built desktop
// (packages/desktop: pnpm install, node build.mjs). Close the app to stop.
import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import {
	createServer as createHttpServer,
	type IncomingMessage,
} from "node:http";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import { createServer } from "vite";
import { devKeyFile, legacyDevKeyFile } from "../src/domain/dev-key-file";
import {
	devDatabaseSsl,
	pendingMigrations,
	pendingMigrationsMessage,
} from "../src/domain/pending-migrations";
import {
	generateTurnBoxKeyPair,
	TurnBoxReplayGuard,
} from "../src/domain/turn-box-grant";
import { changeLogger } from "../src/server/edge/device-hub/dev-hub-ops";
import { type DevelopmentHub, startDevelopmentHub } from "./dev-device-hub";

// YTIMESY_DEV_WEB_PORT / YTIMESY_DEV_EDGE_PORT: another stack beside your own.
const WEB_PORT = Number(process.env.YTIMESY_DEV_WEB_PORT ?? 3000);
const EDGE_PORT = Number(process.env.YTIMESY_DEV_EDGE_PORT ?? 3100);
const origin = `http://127.0.0.1:${WEB_PORT}`;
const root = resolve(import.meta.dirname, "..");

// Fails closed: the production project ref is not kept in this public repo, so
// it comes from YTIMESY_PRODUCTION_DATABASE_REF (the ref in its pooler username).
const productionRef = process.env.YTIMESY_PRODUCTION_DATABASE_REF ?? "";
if (!productionRef)
	throw new Error(
		"Set YTIMESY_PRODUCTION_DATABASE_REF so this can refuse the production database.",
	);
const database = new URL(process.env.DATABASE_URL ?? "").username;
if (!database || database.includes(productionRef))
	throw new Error("This runs on the development database only.");

// The code may need a table the database lacks (a rebase onto a newer main did
// once: creating a chat failed with "relation chat_creation_rate does not
// exist"). Stop here, with the list, instead of failing at the first use.
if (!process.env.YTIMESY_DEV_SKIP_MIGRATION_CHECK) {
	const { default: pg } = await import("pg");
	const client = new pg.Client({
		connectionString: process.env.DATABASE_URL,
		ssl: devDatabaseSsl(process.env.DATABASE_URL ?? ""),
	});
	await client.connect();
	try {
		const recorded = (
			await client.query(
				"select version from supabase_migrations.schema_migrations",
			)
		).rows.map((row: { version: string }) => String(row.version));
		const pending = pendingMigrations(
			readdirSync(join(root, "supabase", "migrations")),
			recorded,
		);
		if (pending.length) throw new Error(pendingMigrationsMessage(pending));
	} finally {
		await client.end();
	}
}

// The same keys every run: a paired computer stays paired. They live in the
// home folder (not the checkout's `.ytimesy`, which a merge once replaced:
// new keys made the paired computer's identity unverifiable and the app paired
// a second computer). Keys an earlier run left in the checkout move out once.
const keyFile = devKeyFile({ env: process.env, home: homedir() });
const legacyKeyFile = legacyDevKeyFile(root);
let keys: { privateKey: string; publicKey: string };
if (existsSync(keyFile)) keys = JSON.parse(await readFile(keyFile, "utf8"));
else if (existsSync(legacyKeyFile)) {
	keys = JSON.parse(await readFile(legacyKeyFile, "utf8"));
	await mkdir(dirname(keyFile), { recursive: true });
	await writeFile(keyFile, JSON.stringify(keys), { mode: 0o600 });
} else {
	keys = await generateTurnBoxKeyPair();
	await mkdir(dirname(keyFile), { recursive: true });
	await writeFile(keyFile, JSON.stringify(keys), { mode: 0o600 });
}
// The usage windows the web app checks on every send; .env may predate them.
process.env.YTIMESY_USER_5H_MICRO_USD ??= "100000000";
process.env.YTIMESY_USER_WEEKLY_MICRO_USD ??= "500000000";
// "Make the app your own" (src/domain/customization-flag.ts): on in local dev unless .env says otherwise.
process.env.YTIMESY_CUSTOMIZATION_USERS ??= "*";
Object.assign(process.env, {
	APP_URL: origin,
	BETTER_AUTH_URL: origin,
	YTIMESY_LOCAL_DEVICES: "*",
	TURN_BOX_EDGE_PRIVATE_KEY: keys.privateKey,
	TURN_BOX_EDGE_PUBLIC_KEY: keys.publicKey,
	YTIMESY_DEVICE_EDGE_URL: `http://127.0.0.1:${EDGE_PORT}`,
});

// ---- the DeviceHub (push to the app) -----------------------------------------
// The edge Worker has one in production; here the same Durable Object runs
// under `wrangler dev --local` so the app's socket, the push that wakes it
// when a turn is queued, and the inbox behave as they do there. If it cannot
// start, the app polls (YTIMESY_DEV_NO_HUB=1 starts without it on purpose).
let hub: DevelopmentHub | null = null;
if (process.env.YTIMESY_DEV_NO_HUB !== "1") {
	try {
		hub = await startDevelopmentHub(keys);
		process.env.YTIMESY_DEV_DEVICE_HUB_URL = hub.url;
		process.env.YTIMESY_DEV_DEVICE_HUB_SECRET = hub.secret;
		console.log(`Device hub: ${hub.url} (push to the app is on)`);
	} catch (error) {
		console.log(
			`Device hub did not start (${String(error)}): the app will poll for turns.`,
		);
	}
}
const logEdge = changeLogger();

// ---- the edge's device API, over the development database ------------------
const { routeTurnBoxEdge } = await import("../src/server/edge/turn-box-routes");
const { createTurnBoxEdgeOps } = await import(
	"../src/server/adapters/turn-box-edge"
);
/** The real ops. */
function edgeOps() {
	return createTurnBoxEdgeOps((run) => run());
}
const edgeDeps = {
	publicKey: keys.publicKey,
	privateKey: keys.privateKey,
	boxUsers: new Set<string>(),
	deviceUsers: new Set(["*"]),
	ops: edgeOps(),
	replay: new TurnBoxReplayGuard(),
	forwardSocket: async () => new Response(null, { status: 503 }),
};
async function readBody(request: IncomingMessage) {
	const chunks: Buffer[] = [];
	for await (const chunk of request) chunks.push(chunk as Buffer);
	return Buffer.concat(chunks);
}
const edge = createHttpServer(async (request, response) => {
	if (hub?.serve(request, response)) return;
	try {
		const raw = await readBody(request);
		const headers = new Headers();
		for (const [name, value] of Object.entries(request.headers))
			if (typeof value === "string") headers.set(name, value);
		const answer = await routeTurnBoxEdge(
			new Request(`http://127.0.0.1:${EDGE_PORT}${request.url}`, {
				method: request.method,
				headers,
				...(raw.length ? { body: raw } : {}),
			}),
			edgeDeps as never,
		);
		const gzip = answer.headers.get("content-encoding") === "gzip";
		const body = Buffer.from(await answer.arrayBuffer());
		const plain = gzip ? gunzipSync(body) : body;
		if (answer.status >= 400)
			logEdge(
				`${request.method} ${request.url}`,
				`edge ${answer.status} ${request.url}: ${plain.toString("utf8").slice(0, 300)}`,
			);
		response.writeHead(
			answer.status,
			Object.fromEntries(
				[...answer.headers].filter(
					([name]) => name !== "content-length" && name !== "content-encoding",
				),
			),
		);
		response.end(plain);
	} catch (error) {
		console.log(`edge error: ${String(error)}`);
		response.writeHead(500).end();
	}
});
edge.on("upgrade", (request, socket, head) => {
	if (hub) hub.upgrade(request, socket, head);
	else socket.destroy();
});
await new Promise<void>((done) => edge.listen(EDGE_PORT, "127.0.0.1", done));

// ---- the web app ------------------------------------------------------------
const web = await createServer({
	server: { host: "127.0.0.1", port: WEB_PORT, strictPort: true },
});
await web.listen();
console.log(`Web app: ${origin}  (edge device API on :${EDGE_PORT})`);

// ---- the desktop app --------------------------------------------------------
const desktop = join(root, "packages", "desktop");
const electron =
	process.platform === "darwin"
		? join(
				desktop,
				"node_modules",
				"electron",
				"dist",
				"Electron.app",
				"Contents",
				"MacOS",
				"Electron",
			)
		: join(desktop, "node_modules", "electron", "dist", "electron");
// YTIMESY_DEV_CDP=<port>: lets a local test driver (Playwright over CDP) look
// at and click through the app. Development only.
const cdp = process.env.YTIMESY_DEV_CDP;
const app: ChildProcess = spawn(
	electron,
	[
		desktop,
		`--app-url=${origin}`,
		// YTIMESY_DEV_USER_DATA: the app's data folder (a throwaway profile).
		...(process.env.YTIMESY_DEV_USER_DATA
			? [`--user-data-dir=${process.env.YTIMESY_DEV_USER_DATA}`]
			: []),
		...(cdp ? [`--remote-debugging-port=${cdp}`] : []),
	],
	{
		stdio: "inherit",
		env: {
			...process.env,
			YTIMESY_DEV_MOCK_KEYCHAIN: "1",
			// The local chat store, written beside the server (docs/design/local-first-chats.md,
			// phase 1), with the server's copy read back at each step to compare.
			// Off in production: this is the only place it is on.
			YTIMESY_LOCAL_FIRST: "*",
			YTIMESY_LOCAL_FIRST_VERIFY: "1",
		},
	},
);
// Stopping this script stops the app (and then the hub and servers, below).
for (const signal of ["SIGTERM", "SIGINT"] as const)
	process.on(signal, () => app.kill("SIGTERM"));
app.on("close", async () => {
	await hub?.stop().catch(() => undefined);
	edge.close();
	await web.close();
	process.exit(0);
});
