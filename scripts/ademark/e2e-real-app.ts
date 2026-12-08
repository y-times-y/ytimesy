// Starts the hidden development desktop app on a throwaway profile against the
// stack in <out>/stack.json (scripts/ademark/stack.ts), signs it in, pairs it
// and takes this computer's Codex login (a COPY of ~/.codex/auth.json in the
// run's own HOME) so local chats use the real model on the Codex plan. It then
// stays up until stopped; other scripts attach over its CDP port.
//
//   node --import tsx scripts/ademark/e2e-real-app.ts --out <dir> [--port 19450] [--folder <path> ...]
//
// Never touches another app instance: own profile, own port, hidden window.
import { execFileSync } from "node:child_process";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { Cdp, type Launched, launch, pageTarget } from "./lib";

const { values } = parseArgs({
	allowPositionals: true,
	options: {
		out: { type: "string" },
		port: { type: "string", default: "19450" },
		folder: { type: "string", multiple: true },
		// Keep the existing profile (a second launch with the same pairing).
		keep: { type: "boolean", default: false },
		"no-codex": { type: "boolean", default: false },
		// A prepared HOME (fixture login copies, symlinks): used as it is, not rebuilt.
		home: { type: "string" },
		// The chats stay in the account (the server holds their content: helpers work): the app does not follow local-first.
		"no-local-first": { type: "boolean", default: false },
		// Local-only: the server holds no record of a chat (YTIMESY_LOCAL_ONLY); the stack needs --local-only too.
		"local-only": { type: "boolean", default: false },
		// A HOME of fixture agent sessions (YTIMESY_AGENT_SESSIONS_HOME).
		"sessions-home": { type: "string" },
		// The folder "Add folder" picks (YTIMESY_DEV_ADD_FOLDER): a driven run has no one to click the native dialog.
		"add-folder": { type: "string" },
	},
});
if (!values.out) throw new Error("--out <dir> is required");
const out = resolve(values.out);
const stack = JSON.parse(readFileSync(join(out, "stack.json"), "utf8")) as {
	origin: string;
	cookie: string;
};
const port = Number(values.port);
const work = join(out, "app");
const home = values.home ?? join(work, "home");
const profile = join(work, "profile");

if (!values.keep) {
	rmSync(work, { recursive: true, force: true });
	mkdirSync(work, { recursive: true });
	if (!values.home) {
		mkdirSync(home, { recursive: true });
		writeFileSync(
			join(home, ".gitconfig"),
			"[user]\n\tname = E2E Proof\n\temail = e2e-proof@example.com\n",
		);
	}
	if (!values["no-codex"] && !values.home) {
		mkdirSync(join(home, ".codex"), { recursive: true });
		copyFileSync(
			join(homedir(), ".codex", "auth.json"),
			join(home, ".codex", "auth.json"),
		);
	}
}

async function attach(p: number) {
	const target = await pageTarget(p, 90_000);
	const c = await Cdp.connect(target.webSocketDebuggerUrl);
	await c.send("Network.enable");
	return c;
}
const start = () =>
	launch({
		profile,
		origin: stack.origin,
		port,
		home,
		// No modelUrl: the real model (the Codex plan's login in HOME).
		extraEnv: {
			...(values["no-local-first"] ? {} : { YTIMESY_LOCAL_FIRST: "*" }),
			...(values["local-only"] ? { YTIMESY_LOCAL_ONLY: "*" } : {}),
			YTIMESY_DEV_AUTO_RECOVERY_FILE: join(work, "recovery.txt"),
			YTIMESY_DEV_AUTO_CONFIRM: "1",
			YTIMESY_DEBUG_HELPERS: join(out, "helpers-trace.jsonl"),
			YTIMESY_DEV_HIDE_WINDOW: "1",
			GIT_CONFIG_GLOBAL: join(home, ".gitconfig"),
			...(values["add-folder"]
				? { YTIMESY_DEV_ADD_FOLDER: values["add-folder"] }
				: {}),
			...(values["sessions-home"]
				? { YTIMESY_AGENT_SESSIONS_HOME: values["sessions-home"] }
				: {}),
		},
	});

let app: Launched;
if (!values.keep) {
	app = start();
	const c = await attach(port);
	await c.send("Network.setCookie", {
		name: "better-auth.session_token",
		value: stack.cookie,
		url: stack.origin,
		httpOnly: true,
		expires: Math.floor(Date.now() / 1000) + 86400,
	});
	await c.send("Page.navigate", { url: stack.origin });
	for (let i = 0; i < 120; i++) {
		const clicked = await c
			.eval<boolean>(
				`(() => { const b=[...document.querySelectorAll('button')].find(e=>e.textContent.trim()==='Continue'); if (b) { b.click(); return true } return false })()`,
				false,
			)
			.catch(() => false);
		const st = await c
			.eval<{ paired: boolean }>(`window.ytimesyDesktop.local.status()`)
			.catch(() => ({ paired: false }));
		if (st.paired) break;
		if (i === 119) throw new Error("the app never paired itself");
		void clicked;
		await delay(500);
	}
	if (!values["no-codex"]) {
		const st = await c.eval<unknown>(
			`window.ytimesyDesktop.local.useLogin('codex-cli')`,
		);
		console.log("useLogin codex-cli ->", JSON.stringify(st).slice(0, 400));
	}
	await delay(1500);
	await app.quit();
	const file = join(profile, "local-chats.json");
	const saved = JSON.parse(readFileSync(file, "utf8"));
	saved.folders = values.folder ?? [];
	writeFileSync(file, JSON.stringify(saved), { mode: 0o600 });
}
if (values.keep && values.folder?.length) {
	const file = join(profile, "local-chats.json");
	const saved = JSON.parse(readFileSync(file, "utf8"));
	saved.folders = values.folder;
	writeFileSync(file, JSON.stringify(saved), { mode: 0o600 });
}
app = start();
const c = await attach(port);
console.log(`APP READY pid=${app.pid} cdp=${port}`);
void c;
void existsSync;
void execFileSync;
const stop = async () => {
	await app.quit();
	process.exit(0);
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
await new Promise(() => undefined);
