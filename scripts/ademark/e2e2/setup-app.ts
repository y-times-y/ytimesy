// Second end-to-end pass, setup: a hidden unpackaged app profile that is signed in
// to a stack (stack.ts --hub), paired, with the scripted model's key, and one
// project folder (a repository whose origin is a bare folder).
//   node --import tsx scripts/ademark/e2e2/setup-app.ts --out <stack out> --work <dir> [--port 49300] [--local-first *]
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { Cdp, launch, pageTarget } from "../lib";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		work: { type: "string" },
		port: { type: "string", default: "49300" },
		"local-first": { type: "string", default: "*" },
		// The project folder (default: <work>/code/app) and whether the app runs with the real HOME (a folder under ~/Documents needs it).
		"repo-dir": { type: "string" },
		"real-home": { type: "boolean", default: false },
		identity: { type: "boolean", default: false },
	},
});
const out = resolve(values.out as string);
const work = resolve(values.work as string);
const stack = JSON.parse(readFileSync(join(out, "stack.json"), "utf8")) as {
	origin: string;
	cookie: string;
	modelUrl: string;
};
const fixtureHome = join(work, "home");
const home = values["real-home"] ? (process.env.HOME as string) : fixtureHome;
const repo = values["repo-dir"]
	? resolve(values["repo-dir"])
	: join(work, "code", "app");
const bare = join(work, "remote.git");
const profile = join(work, "profile");
rmSync(work, { recursive: true, force: true });
for (const d of [repo, bare, fixtureHome]) mkdirSync(d, { recursive: true });
writeFileSync(
	join(fixtureHome, ".gitconfig"),
	// --identity: this computer's own version control has a user identity.
	values.identity
		? "[user]\n\tname = E2E User\n\temail = e2e-user@example.com\n"
		: "",
);
const gitEnv = {
	...process.env,
	HOME: fixtureHome,
	GIT_CONFIG_GLOBAL: join(fixtureHome, ".gitconfig"),
	GIT_AUTHOR_NAME: "Proof User",
	GIT_AUTHOR_EMAIL: "proof@example.com",
	GIT_COMMITTER_NAME: "Proof User",
	GIT_COMMITTER_EMAIL: "proof@example.com",
};
const run = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, env: gitEnv, encoding: "utf8" }).trim();
run(bare, "init", "--quiet", "--bare", "-b", "main");
run(repo, "init", "--quiet", "-b", "main");
writeFileSync(join(repo, "README.md"), "# proof app\n");
run(repo, "add", ".");
run(repo, "commit", "--quiet", "-m", "first");
run(repo, "remote", "add", "origin", "https://github.com/acme/app.git");
run(repo, "config", `url.${bare}.insteadOf`, "https://github.com/acme/app.git");
run(repo, "push", "--quiet", "origin", "main");

const port = Number(values.port);
const app = launch({
	profile,
	origin: stack.origin,
	port,
	home,
	modelUrl: stack.modelUrl,
	extraEnv: {
		YTIMESY_LOCAL_FIRST: values["local-first"] as string,
		YTIMESY_DEV_AUTO_RECOVERY_FILE: join(work, "recovery.txt"),
		YTIMESY_DEV_AUTO_CONFIRM: "1",
		YTIMESY_DEV_HIDE_WINDOW: "1",
	},
});
const target = await pageTarget(port, 90_000);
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
for (let i = 0; i < 240; i++) {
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
	if (i > 230) throw new Error(`never paired (clicked=${clicked})`);
	await delay(500);
}
await c.eval(
	`window.ytimesyDesktop.local.setModelKey('anthropic','sk-ant-proof-key')`,
);
await delay(1500);
await app.quit();
const file = join(profile, "local-chats.json");
const saved = JSON.parse(readFileSync(file, "utf8"));
saved.folders = [repo];
writeFileSync(file, JSON.stringify(saved), { mode: 0o600 });
console.log("SETUP DONE", { profile, home, repo });
process.exit(0);
