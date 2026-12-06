// Second end-to-end pass, item 6: who a local chat's commit is by. A chat on this computer whose scripted
// model writes a file with its bash tool; the turn's commit on the chat's branch is read back.
//   node --import tsx scripts/ademark/e2e2/commit-attr.ts --out <stack out> [--identity] [--port 49500]
// --identity: the computer's own git config has a user (author = that user, committer = the bot).
// Without it the author is the bot too. The bot's Co-authored-by trailer must be in the message once.
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import pg from "pg";
import { Cdp, launch, pageTarget } from "../lib";
import { COMPOSER, chooseLocal, newChat, sendText, waitFor } from "./drive";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		port: { type: "string", default: "49500" },
		identity: { type: "boolean", default: false },
		// The stack and the app run with the local-first flag off.
		"flag-off": { type: "boolean", default: false },
	},
});
const out = resolve(values.out as string);
const port = Number(values.port);
const stack = JSON.parse(readFileSync(join(out, "stack.json"), "utf8")) as {
	origin: string;
	modelUrl: string;
	databaseUrl: string;
};
const work = join(
	out,
	`commit-attr-${values.identity ? "identity" : "none"}${values["flag-off"] ? "-off" : ""}`,
);
const results: Record<string, unknown> = { identity: values.identity };
const setup = spawnSync(
	"node",
	[
		"--import",
		"tsx",
		join(import.meta.dirname, "setup-app.ts"),
		"--out",
		out,
		"--work",
		work,
		"--port",
		String(port),
		...(values.identity ? ["--identity"] : []),
		"--local-first",
		values["flag-off"] ? "" : "*",
	],
	{ encoding: "utf8", timeout: 240_000 },
);
results.setup = setup.stdout.trim().split("\n").slice(-1)[0];
// A builder lead (project Y off): it has the file tools itself.
const db = new pg.Client({ connectionString: stack.databaseUrl });
await db.connect();
await db.query(`update project set y_enabled=false`);
await db.end();
const NEEDLE = "make the hello file e2e2";
writeFileSync(
	join(out, "model-script.json"),
	JSON.stringify({
		[NEEDLE]: [
			{ tool: "bash", input: { command: "echo hello > hello.txt" } },
			{ text: "Done: hello.txt written." },
		],
	}),
);
writeFileSync(join(out, "model-delay-ms"), "0");
const app = launch({
	profile: join(work, "profile"),
	origin: stack.origin,
	port,
	home: join(work, "home"),
	modelUrl: stack.modelUrl,
	extraEnv: {
		YTIMESY_DEV_AUTO_RECOVERY_FILE: join(work, "recovery.txt"),
		YTIMESY_DEV_AUTO_CONFIRM: "1",
		YTIMESY_DEV_HIDE_WINDOW: "1",
		...(values["flag-off"] ? {} : { YTIMESY_LOCAL_FIRST: "*" }),
	},
});
try {
	const target = await pageTarget(port, 90_000);
	const c = await Cdp.connect(target.webSocketDebuggerUrl);
	await waitFor(c, COMPOSER, 60_000);
	await delay(3000);
	await newChat(c);
	await chooseLocal(c);
	results.sent = await sendText(c, NEEDLE);
	results.answered = await waitFor(
		c,
		`document.body.innerText.includes('hello.txt written')`,
		90_000,
	);
	await delay(4000);
	const repo = join(work, "code", "app");
	const branches = execFileSync(
		"git",
		[
			"-C",
			repo,
			"branch",
			"--list",
			"ytimesy/local-*",
			"--format=%(refname:short)",
		],
		{ encoding: "utf8" },
	)
		.trim()
		.split("\n");
	results.branches = branches;
	const branch = branches[0] as string;
	results.commit = execFileSync(
		"git",
		[
			"-C",
			repo,
			"log",
			branch,
			"-1",
			"--format=author=%an <%ae>%ncommitter=%cn <%ce>%n%B",
		],
		{ encoding: "utf8" },
	);
	const message = execFileSync(
		"git",
		["-C", repo, "log", branch, "-1", "--format=%B"],
		{ encoding: "utf8" },
	);
	results.trailerCount = message
		.split("\n")
		.filter((l) => l.startsWith("Co-authored-by: ytimesy-agent[bot]")).length;
	results.files = execFileSync(
		"git",
		["-C", repo, "show", "--stat", "--format=", branch],
		{ encoding: "utf8" },
	).trim();
	c.close();
} catch (error) {
	results.error = String(error);
} finally {
	app.kill();
	rmSync(join(out, "model-script.json"), { force: true });
}
console.log(JSON.stringify(results, null, 2));
process.exit(0);
