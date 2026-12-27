import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FOLDER_ACCESS_MESSAGE } from "#/domain/folder-access";
import { runClaudeCodeOnComputer } from "./device-claude-code";

/**
 * A Claude Code turn that cannot start must end with a reason in the chat, and
 * one that starts but never answers must end too: the chat never stays on
 * "Starting…". (Found on the owner's dev app: a chat whose folder was not a
 * usable repository threw before the CLI started, the runner swallowed it, and
 * the turn sat running until the server's sweeper failed it without a word.)
 */
const folders: string[] = [];
afterEach(() => {
	for (const folder of folders.splice(0))
		fs.rmSync(folder, { recursive: true, force: true });
});

function temp(prefix: string) {
	const folder = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
	folders.push(folder);
	return folder;
}

function repository() {
	const folder = temp("ytimesy-cc-start-");
	const git = (...args: string[]) =>
		execFileSync("git", args, { cwd: folder, stdio: "ignore" });
	git("init", "-q", "-b", "main");
	git("config", "user.email", "t@example.com");
	git("config", "user.name", "t");
	fs.writeFileSync(path.join(folder, "README.md"), "x");
	git("add", ".");
	git("commit", "-q", "-m", "init");
	return folder;
}

function script(body: string) {
	const bin = path.join(temp("ytimesy-cc-bin-"), "claude");
	fs.writeFileSync(bin, `#!/usr/bin/env node\n${body}\n`, { mode: 0o755 });
	return bin;
}

const ANSWER = `console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'Hi there.', session_id: '11111111-1111-4111-8111-111111111111' }));`;

function fakeSession(input: {
	port: (op: string) => Promise<unknown>;
	renew?: () => Promise<string>;
	items?: unknown[];
}) {
	const finalized: { state: string; items: unknown[] }[] = [];
	return {
		finalized,
		value: {
			turn: {
				id: "turn-1",
				session_id: "22222222-2222-4222-8222-222222222222",
				model_id: "claude-haiku-5-5",
			},
			history: async () => ({
				items: input.items ?? [],
				messages: [{ role: "user", content: "hello" }],
			}),
			port: input.port,
			renew: input.renew ?? (async () => "ok"),
			publishProgress: () => undefined,
			finalize: async (state: string, items: unknown[]) => {
				finalized.push({ state, items });
				return state;
			},
		} as never,
	};
}

function env() {
	const home = temp("ytimesy-cc-home-");
	return {
		...process.env,
		HOME: home,
		YTIMESY_STATE_DIR: path.join(home, "state"),
	};
}

const text = (value: unknown) => JSON.stringify(value);

describe("a Claude Code turn that cannot start", () => {
	it("says why in the chat when the folder is gone, instead of throwing", async () => {
		const gone = path.join(temp("ytimesy-cc-gone-"), "missing");
		const fake = fakeSession({
			port: async (op) => (op === "devicePlacement" ? { folder: gone } : null),
		});
		const outcome = await runClaudeCodeOnComputer(fake.value, {
			allowed: () => true,
			detectVersion: async () => null,
			bin: script(ANSWER),
			env: env(),
		});
		expect(outcome).toBe("failed");
		expect(fake.finalized).toHaveLength(1);
		expect(fake.finalized[0]?.state).toBe("failed");
		expect(text(fake.finalized[0]?.items)).toContain(
			"is gone from this computer",
		);
	});

	it.runIf(process.getuid?.() !== 0 && process.platform !== "win32")(
		"keeps the person's message when the folder is refused",
		async () => {
			const folder = repository();
			const sent = { kind: "userMessage", id: "turn-1:user", text: "hello" };
			const fake = fakeSession({
				items: [sent],
				port: async (op) => (op === "devicePlacement" ? { folder } : null),
			});
			fs.chmodSync(folder, 0o000);
			const outcome = await runClaudeCodeOnComputer(fake.value, {
				allowed: () => true,
				detectVersion: async () => null,
				bin: script(ANSWER),
				env: env(),
			}).finally(() => fs.chmodSync(folder, 0o700));
			expect(outcome).toBe("failed");
			expect(fake.finalized[0]?.items).toEqual([
				sent,
				expect.objectContaining({
					kind: "error",
					message: FOLDER_ACCESS_MESSAGE,
				}),
			]);
		},
	);

	it("says why in the chat when the folder is not a usable repository", async () => {
		// A .git folder without a HEAD (a half-removed repository).
		const broken = temp("ytimesy-cc-broken-");
		fs.mkdirSync(path.join(broken, ".git", "objects"), { recursive: true });
		const fake = fakeSession({
			port: async (op) =>
				op === "devicePlacement" ? { folder: broken } : null,
		});
		const outcome = await runClaudeCodeOnComputer(fake.value, {
			allowed: () => true,
			detectVersion: async () => null,
			bin: script(ANSWER),
			env: env(),
		});
		expect(outcome).toBe("failed");
		expect(fake.finalized[0]?.state).toBe("failed");
		expect(text(fake.finalized[0]?.items)).toContain('"kind":"error"');
	});

	it("ends with a plain line, not a hang, when anything before the CLI throws", async () => {
		const fake = fakeSession({
			port: async (op) => {
				if (op === "devicePlacement") throw new Error("edge went away");
				return null;
			},
		});
		const outcome = await runClaudeCodeOnComputer(fake.value, {
			allowed: () => true,
			detectVersion: async () => null,
			bin: script(ANSWER),
			env: env(),
		});
		expect(outcome).toBe("failed");
		expect(fake.finalized[0]?.state).toBe("failed");
		expect(text(fake.finalized[0]?.items)).toContain(
			"Claude Code could not start",
		);
		// The error's own text can carry paths or secrets: not shown.
		expect(text(fake.finalized[0]?.items)).not.toContain("edge went away");
	});
});

describe("a Claude Code turn that starts and never answers", () => {
	it("ends with a visible error after the start bound, and the CLI is stopped", async () => {
		const folder = repository();
		const marker = path.join(temp("ytimesy-cc-mark-"), "pid");
		const bin = script(
			`require('node:fs').writeFileSync(${JSON.stringify(marker)}, String(process.pid)); setInterval(() => {}, 1000);`,
		);
		const fake = fakeSession({ port: async () => ({ folder }) });
		const started = Date.now();
		const outcome = await runClaudeCodeOnComputer(fake.value, {
			allowed: () => true,
			detectVersion: async () => null,
			bin,
			pollMs: 50,
			startBoundMs: 600,
			env: env(),
		});
		expect(outcome).toBe("failed");
		expect(Date.now() - started).toBeLessThan(10_000);
		expect(fake.finalized[0]?.state).toBe("failed");
		expect(text(fake.finalized[0]?.items)).toContain("did not answer");
		const pid = Number(fs.readFileSync(marker, "utf8"));
		await new Promise((resolve) => setTimeout(resolve, 300));
		expect(() => process.kill(pid, 0)).toThrow();
	}, 30_000);

	it("a Stop ends it as cancelled before the bound", async () => {
		const folder = repository();
		const bin = script("setInterval(() => {}, 1000);");
		let renewals = 0;
		const fake = fakeSession({
			port: async () => ({ folder }),
			renew: async () => (++renewals >= 3 ? "cancel" : "ok"),
		});
		const outcome = await runClaudeCodeOnComputer(fake.value, {
			allowed: () => true,
			detectVersion: async () => null,
			bin,
			pollMs: 50,
			startBoundMs: 20_000,
			env: env(),
		});
		expect(outcome).toBe("cancelled");
		expect(fake.finalized[0]?.state).toBe("cancelled");
	}, 30_000);

	it("a Stop before the CLI starts ends it as cancelled, and a retry on the same chat runs", async () => {
		const folder = repository();
		const e = env();
		let cancel = true;
		const first = fakeSession({
			port: async () => ({ folder }),
			renew: async () => (cancel ? "cancel" : "ok"),
		});
		expect(
			await runClaudeCodeOnComputer(first.value, {
				allowed: () => true,
				detectVersion: async () => null,
				bin: script(ANSWER),
				pollMs: 50,
				env: e,
			}),
		).toBe("cancelled");
		expect(first.finalized[0]?.state).toBe("cancelled");
		cancel = false;
		const second = fakeSession({ port: async () => ({ folder }) });
		expect(
			await runClaudeCodeOnComputer(second.value, {
				allowed: () => true,
				detectVersion: async () => null,
				bin: script(ANSWER),
				pollMs: 50,
				env: e,
			}),
		).toBe("completed");
		expect(second.finalized[0]?.state).toBe("completed");
	}, 30_000);
});

describe("a Claude Code that is not signed in", () => {
	it("ends with one friendly line and the sign-in fix, not the CLI's text", async () => {
		const folder = repository();
		// The exact stream `claude -p` prints with no login (observed with an empty HOME).
		const bin = script(
			`console.log(JSON.stringify({ type: 'assistant', error: 'authentication_failed', message: { content: [{ type: 'text', text: 'Not logged in \\u00b7 Please run /login' }] } }));
console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: true, result: 'Not logged in \\u00b7 Please run /login', session_id: '11111111-1111-4111-8111-111111111111' }));
process.exit(1);`,
		);
		const fake = fakeSession({ port: async () => ({ folder }) });
		const outcome = await runClaudeCodeOnComputer(fake.value, {
			allowed: () => true,
			detectVersion: async () => null,
			bin,
			env: env(),
		});
		expect(outcome).toBe("failed");
		const shown = text(fake.finalized[0]?.items);
		expect(shown).toContain("Claude Code is not signed in.");
		expect(shown).toContain('"needs":"claude-code-sign-in"');
		expect(shown).not.toContain("Please run /login");
	}, 30_000);
});
