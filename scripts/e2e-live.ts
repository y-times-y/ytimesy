/**
 * End-to-end check on the live app, as the synthetic test account (docs/testing-live.md):
 * signs in, opens a new chat, sends a message, and requires the model's reply.
 * Run it after every deploy and before moving any traffic to a new path.
 *
 *   YTIMESY_TEST_SESSION_TOKEN=... node --import tsx scripts/e2e-live.ts [--base https://ytimesy.com] [--wait 90000]
 *
 * Exit 0 only when the reply arrives. It prints what it saw, never a secret.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const argv = process.argv.slice(2);
const flag = (name: string, fallback: string) => {
	const at = argv.indexOf(name);
	return at >= 0 && argv[at + 1] ? (argv[at + 1] as string) : fallback;
};
const base = flag("--base", "https://ytimesy.com");
const wait = flag("--wait", "90000");
const word = `pong${Math.random().toString(36).slice(2, 6)}`;

if (!process.env.YTIMESY_TEST_SESSION_TOKEN) {
	console.error("YTIMESY_TEST_SESSION_TOKEN is not set.");
	process.exit(2);
}
const dir = mkdtempSync(join(tmpdir(), "e2e-live-"));
try {
	// The project exists (seed restores it), then a new chat opens with the shortcut.
	const seed = spawnSync(
		"node",
		["--import", "tsx", "scripts/test-session.ts", "seed", "--base", base],
		{ encoding: "utf8" },
	);
	if (seed.status !== 0)
		throw new Error(`seed failed: ${seed.stderr.slice(0, 300)}`);
	const shot = spawnSync(
		"node",
		[
			"--import",
			"tsx",
			"scripts/test-session.ts",
			"shot",
			"--base",
			base,
			"--path",
			"/",
			"--out",
			join(dir, "e2e.png"),
			"--step",
			"wait:5000",
			"--step",
			"press:Meta+Shift+O",
			"--step",
			"wait:3000",
			"--step",
			`fill:Task description=Reply with exactly the word ${word} and nothing else.`,
			"--step",
			"press:Enter",
			"--step",
			`wait:${wait}`,
		],
		{ encoding: "utf8", maxBuffer: 20_000_000 },
	);
	if (shot.status !== 0)
		throw new Error(`browser run failed: ${shot.stderr.slice(0, 400)}`);
	const text: string = JSON.parse(shot.stdout).text;
	const sent = text.indexOf(`exactly the word ${word}`);
	// Only the assistant's reply is the word alone on a line (the title and the prompt are sentences).
	const replied = text.split("\n").some((line) => line.trim() === word);
	console.log(
		replied
			? `PASS: the chat answered (${word})`
			: "FAIL: no reply to the message",
	);
	if (!replied) console.log(text.slice(Math.max(0, sent - 50), sent + 500));
	process.exit(replied ? 0 : 1);
} finally {
	rmSync(dir, { recursive: true, force: true });
}
