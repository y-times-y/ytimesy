// The desktop app's version display and update screens, in the real desktop app
// (hidden window, throwaway profile, ports and database; page screenshots only):
//
//   node --import tsx scripts/ademark/stack.ts --out <dir> --desktop-min 0.2.0 --desktop-latest 0.3.0
//   node --import tsx scripts/ademark/measure.ts --out <dir> --tests setup
//   ADEMARK_APP=<electron> ADEMARK_APP_DIR=packages/desktop \
//   node --import tsx scripts/ademark/versioning-proof.ts --out <dir> --shots <dir> [--port 19481]
//
// Three launches of the same app against that stack:
//   A. current version, no fake update: Settings > This computer shows the
//      version row (About) with channel, commit and a Copy button; /api/version
//      names the policy.
//   B. a fake update with the app's current version BELOW the stack's minimum:
//      the blocking "Update required" screen with Update now.
//   C. a fake update on a build that cannot install (unsigned), current version
//      at the minimum: the quiet "is available" note with Download and the
//      "Updates need a signed build" reason; nothing blocks.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { Cdp, copyProfile, launch, pageTarget } from "./lib";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		shots: { type: "string" },
		port: { type: "string", default: "19481" },
	},
});
if (!values.out || !values.shots)
	throw new Error("--out and --shots are required");
const out = resolve(values.out);
const shots = resolve(values.shots);
mkdirSync(shots, { recursive: true });
const stack = JSON.parse(readFileSync(join(out, "stack.json"), "utf8")) as {
	origin: string;
	modelUrl: string;
};
const report: Record<string, unknown> = {};
const started = Date.now();
const step = (name: string) =>
	console.log(`[${Math.round((Date.now() - started) / 1000)}s] ${name}`);

async function waitFor(c: Cdp, expression: string, timeoutMs = 30_000) {
	const end = Date.now() + timeoutMs;
	for (;;) {
		try {
			if (await c.eval<boolean>(`Boolean(${expression})`, false)) return true;
		} catch {
			// navigating
		}
		if (Date.now() > end) return false;
		await delay(100);
	}
}
async function snap(c: Cdp, name: string) {
	await c.send("Emulation.setDeviceMetricsOverride", {
		width: 1280,
		height: 800,
		deviceScaleFactor: 1,
		mobile: false,
	});
	await delay(400);
	const { data } = await c.send("Page.captureScreenshot", { format: "png" });
	writeFileSync(join(shots, `${name}.png`), Buffer.from(data, "base64"));
}

/** One launch of the app: `body` runs against its page; the app is always stopped after. */
async function session(
	label: string,
	port: number,
	extraEnv: Record<string, string>,
	body: (c: Cdp) => Promise<void>,
) {
	step(`launch ${label}`);
	const profile = join(out, `profile-versioning-${label}`);
	copyProfile(join(out, "profile-base"), profile);
	const app = launch({
		profile,
		origin: stack.origin,
		port,
		home: join(out, "home"),
		modelUrl: stack.modelUrl,
		extraEnv: {
			YTIMESY_LOCAL_FIRST: "*",
			YTIMESY_DEV_AUTO_RECOVERY_FILE: join(out, "recovery.txt"),
			YTIMESY_DEV_AUTO_CONFIRM: "1",
			YTIMESY_DEV_HIDE_WINDOW: "1",
			...extraEnv,
		},
	});
	let c: Cdp | undefined;
	try {
		const target = await pageTarget(port, 90_000);
		c = await Cdp.connect(target.webSocketDebuggerUrl);
		await c.send("Network.enable");
		await c.send("Runtime.enable");
		await c.send("Page.enable");
		await body(c);
	} finally {
		c?.close();
		app.kill();
	}
}

const base = Number(values.port);
try {
	// ---- the server's policy, as the app reads it
	const policy = await fetch(`${stack.origin}/api/version`).then((r) =>
		r.json(),
	);
	report.policy = policy;

	// ---- A. the version row in Settings
	await session("a", base, {}, async (c) => {
		await waitFor(c, `window.ytimesyDesktop`, 60_000);
		await c.send("Page.navigate", {
			url: `${stack.origin}/?settings=computer`,
		});
		report.aSettingsRow = await waitFor(
			c,
			`document.querySelector('[data-app-version]')`,
			60_000,
		);
		report.aVersionText = await c.eval(
			`document.querySelector('[data-app-version]')?.textContent ?? null`,
			false,
		);
		report.aHeading = await c.eval(
			`document.querySelector('[data-kind="app-updates"] h3')?.textContent ?? null`,
			false,
		);
		report.aCopyButton = await c.eval(
			`Boolean(document.querySelector('[data-copy-version]'))`,
			false,
		);
		report.aAbout = await c.eval(`window.ytimesyDesktop.about?.()`, true);
		report.aRequiredScreen = await c.eval(
			`Boolean(document.querySelector('[data-desktop-update="required"]'))`,
			false,
		);
		await c.eval(
			`document.querySelector('[data-kind="app-updates"]')?.scrollIntoView({ block: 'center' })`,
			false,
		);
		await snap(c, "a-settings-version");
	});

	// ---- B. below the server's minimum: Update required
	await session(
		"b",
		base + 1,
		{
			YTIMESY_DEV_UPDATE_READY: "0.3.0",
			YTIMESY_DEV_UPDATE_CURRENT_VERSION: "0.1.5",
		},
		async (c) => {
			report.bRequired = await waitFor(
				c,
				`document.querySelector('[data-desktop-update="required"]')`,
				90_000,
			);
			report.bText = await c.eval(
				`document.querySelector('[data-desktop-update="required"]')?.innerText ?? null`,
				false,
			);
			report.bButtons = await c.eval(
				`[...document.querySelectorAll('[data-desktop-update="required"] button')].map(b => b.textContent)`,
				false,
			);
			// It covers the page: the element at the centre of the window is inside it.
			report.bCoversPage = await c.eval(
				`(() => { const e = document.elementFromPoint(innerWidth / 2, innerHeight / 2); return Boolean(e?.closest('[data-desktop-update="required"]')); })()`,
				false,
			);
			await snap(c, "b-update-required");
		},
	);

	// ---- C. a build that cannot install: the honest note, nothing blocks
	await session(
		"c",
		base + 2,
		{
			YTIMESY_DEV_UPDATE_READY: "0.3.0",
			YTIMESY_DEV_UPDATE_CURRENT_VERSION: "0.2.0",
			YTIMESY_DEV_UPDATE_UNSIGNED: "1",
		},
		async (c) => {
			report.cNote = await waitFor(
				c,
				`document.querySelector('[data-desktop-update="ready"]')`,
				90_000,
			);
			report.cText = await c.eval(
				`document.querySelector('[data-desktop-update="ready"]')?.innerText ?? null`,
				false,
			);
			report.cReason = await c.eval(
				`document.querySelector('[data-desktop-update="ready"] [title]')?.getAttribute('title') ?? null`,
				false,
			);
			report.cBlocking = await c.eval(
				`Boolean(document.querySelector('[data-desktop-update="required"]'))`,
				false,
			);
			await snap(c, "c-unsigned-note");
		},
	);
} finally {
	writeFileSync(join(shots, "report.json"), JSON.stringify(report, null, 2));
	console.log(JSON.stringify(report, null, 2));
}
