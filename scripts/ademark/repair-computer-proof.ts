// The duplicate-computer repair, in the real desktop app (hidden window, throwaway profile, ports
// and database; never your real data):
//
//   ADEMARK_APP=<electron> ADEMARK_APP_DIR=packages/desktop \
//   node --import tsx scripts/ademark/repair-computer-proof.ts --out <dir> [--port 19495]
//
// Needs stack.ts running in the same --out. The app pairs itself. Then, with the app closed, its saved
// file is changed the way the incident changed it (the identity unusable and the earlier computer
// forgotten, as an app paired before `lastDeviceId` existed ends up after its identity is refused):
//   A. restart the same profile: still ONE computer (the same id);
//   B. the saved identity and `lastDeviceId` are removed but the install key stays: the app pairs
//      again as the SAME computer (still one active row);
//   C. control, the old behaviour: the saved identity, `lastDeviceId` AND the install key are
//      removed: a SECOND computer row appears (this is the incident).
// Reports the active local_device rows after each step. Page access only through CDP evaluate.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import pg from "pg";
import { Cdp, type Launched, launch, pageTarget } from "./lib";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		port: { type: "string", default: "19495" },
	},
});
if (!values.out) throw new Error("--out <dir> is required");
const out = resolve(values.out);
const port = Number(values.port);
const stack = JSON.parse(readFileSync(join(out, "stack.json"), "utf8")) as {
	origin: string;
	cookie: string;
	databaseUrl: string;
};
const work = join(out, "repair-computer");
const home = join(work, "home");
const profile = join(work, "profile");
rmSync(work, { recursive: true, force: true });
for (const dir of [home, profile]) mkdirSync(dir, { recursive: true });
const results: Record<string, unknown> = {};

// The whole proof is bounded.
const launched: Launched[] = [];
const overall = setTimeout(() => {
	console.error("[proof] overall timeout (5 minutes)");
	results.timedOut = true;
	console.log(JSON.stringify(results, null, 1));
	for (const app of launched) app.kill();
	process.exit(2);
}, 300_000);
overall.unref?.();
for (const event of ["uncaughtException", "unhandledRejection"] as const)
	process.on(event, (error) => {
		console.error(`[proof] ${event}:`, error);
		for (const app of launched) app.kill();
		process.exit(1);
	});

const database = new pg.Client({ connectionString: stack.databaseUrl });
await database.connect();
const computers = async () =>
	(
		await database.query<{ id: string; computer_key: string | null }>(
			"select id::text, computer_key from local_device where revoked_at is null order by created_at",
		)
	).rows;

const start = () => {
	const app = launch({
		profile,
		origin: stack.origin,
		port,
		home,
		extraEnv: { YTIMESY_LOCAL_FIRST: "*", YTIMESY_DEV_HIDE_WINDOW: "1" },
	});
	launched.push(app);
	return app;
};
async function attach() {
	const target = await pageTarget(port, 90_000, (u) =>
		u.startsWith(stack.origin),
	);
	const c = await Cdp.connect(target.webSocketDebuggerUrl);
	await c.send("Network.enable");
	await c.send("Network.setCookie", {
		name: "better-auth.session_token",
		value: stack.cookie,
		url: stack.origin,
		httpOnly: true,
		expires: Math.floor(Date.now() / 1000) + 86400,
	});
	await c.send("Page.navigate", { url: stack.origin });
	return c;
}
type Status = {
	paired: boolean;
	deviceId: string | null;
	computerKey?: string;
};
async function waitPaired(c: Cdp) {
	for (let i = 0; i < 160; i++) {
		const st = await c
			.eval<Status>(`window.ytimesyDesktop.local.status()`)
			.catch(() => ({ paired: false, deviceId: null }) as Status);
		if (st.paired) return st;
		await delay(500);
	}
	throw new Error("the app never paired itself");
}
const savedFile = join(profile, "local-chats.json");
const edit = (change: (saved: Record<string, unknown>) => void) => {
	const saved = JSON.parse(readFileSync(savedFile, "utf8")) as Record<
		string,
		unknown
	>;
	change(saved);
	writeFileSync(savedFile, JSON.stringify(saved), { mode: 0o600 });
};
async function runOnce() {
	const app = start();
	const c = await attach();
	const status = await waitPaired(c);
	await delay(1500);
	await app.quit();
	return status;
}

try {
	const first = await runOnce();
	results.first = {
		deviceId: first.deviceId,
		hasComputerKey: Boolean(first.computerKey),
		active: (await computers()).length,
	};

	// A. the same profile again.
	const again = await runOnce();
	results.restart = {
		sameDevice: again.deviceId === first.deviceId,
		active: (await computers()).length,
	};

	// B. identity lost, install key kept: the same computer.
	edit((saved) => {
		delete saved.device;
		delete saved.lastDeviceId;
	});
	const rekeyed = await runOnce();
	results.identityLostKeyKept = {
		sameDevice: rekeyed.deviceId === first.deviceId,
		active: (await computers()).length,
	};

	// C. control: the old behaviour (nothing tells the server it is the same install).
	edit((saved) => {
		delete saved.device;
		delete saved.lastDeviceId;
		delete saved.computerKey;
	});
	const control = await runOnce();
	results.control = {
		sameDevice: control.deviceId === first.deviceId,
		active: (await computers()).length,
	};
	results.pass =
		(results.first as { active: number }).active === 1 &&
		(results.restart as { sameDevice: boolean }).sameDevice === true &&
		(results.identityLostKeyKept as { sameDevice: boolean; active: number })
			.sameDevice === true &&
		(results.identityLostKeyKept as { active: number }).active === 1 &&
		(results.control as { active: number }).active === 2;
} finally {
	await database.end().catch(() => undefined);
	for (const app of launched) app.kill();
	console.log(JSON.stringify(results, null, 1));
}
process.exit(0);
