/**
 * The crash harness (docs/design/local-first-spike.md section 3, promoted to a
 * test): a child process writes a scripted turn through the real store and is
 * sent SIGKILL at every write boundary (item append, checkpoint, finalize,
 * message receipt, tool journal), before BEGIN, before COMMIT and after COMMIT
 * before its acknowledgement. Afterwards: zero acknowledged loss, a clean
 * integrity check, every record opens, the turn is recovered. Then random
 * kills of a continuous writer, and a WAL cut short.
 *
 * `kill -9` cannot lose a committed transaction (it is in the OS cache); power
 * loss is what `synchronous=FULL` plus `fullfsync` is for and is not simulated.
 */
import { type ChildProcess, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ChatStore } from "./store.ts";

const KEY = crypto.randomBytes(32);
const CHILD = path.join(import.meta.dirname, "crash-child.ts");
let base: string;
beforeAll(() => {
	base = fs.mkdtempSync(path.join(os.tmpdir(), "yt-crash-"));
});
afterAll(() => fs.rmSync(base, { recursive: true, force: true }));

type Run = { stdout: string; signal: string | null; code: number | null };
/** `killAfterAcks`: SIGKILL a random few ms after that many writes were acknowledged (startup time varies under load). */
function child(
	dir: string,
	mode: string,
	kill?: string,
	killAfterAcks?: number,
) {
	return new Promise<Run>((resolve) => {
		const proc: ChildProcess = spawn(
			process.execPath,
			[
				"--import",
				"tsx",
				CHILD,
				dir,
				KEY.toString("hex"),
				mode,
				...(kill ? [`kill=${kill}`] : []),
			],
			{
				cwd: path.resolve(import.meta.dirname, "../../../../.."),
				stdio: ["ignore", "pipe", "ignore"],
			},
		);
		let stdout = "";
		let scheduled = false;
		proc.stdout?.on("data", (chunk) => {
			stdout += chunk;
			if (killAfterAcks && !scheduled && acks(stdout).length >= killAfterAcks) {
				scheduled = true;
				setTimeout(() => proc.kill("SIGKILL"), Math.floor(Math.random() * 120));
			}
		});
		proc.on("exit", (code, signal) => resolve({ stdout, signal, code }));
	});
}
/** Windows reports a killed process as an exit with code 1 and no signal. */
const killedItself = (run: Run) =>
	run.stdout.endsWith("KILL\n") &&
	(process.platform === "win32" ? run.code === 1 : run.signal === "SIGKILL");
const acks = (stdout: string) =>
	stdout
		.split("\n")
		.filter((line) => line.startsWith("ACK "))
		.map((line) => ({
			label: line.split(" ")[2] as string,
			items: Number(line.match(/items=(\d+)/)?.[1]),
		}));

function inspect(dir: string, chat: string) {
	const store = ChatStore.open(dir, KEY);
	try {
		const rows = store.itemSummaries(chat);
		return {
			integrity: store.integrity(),
			undecryptable: store.undecryptable(),
			contiguous: rows.every((row, index) => row.position === index),
			items: rows.length,
			messages: store.chats().length ? store.messages(chat).length : 0,
			turns: store.turns(),
			store,
		};
	} catch (error) {
		store.close();
		throw error;
	}
}

const BOUNDARIES: [string, number[]][] = [
	["receipt", [1]],
	["item-append", [1, 2, 7, 13, 14, 15]],
	["journal", [1, 2]],
	["checkpoint", [1]],
	["finalize", [1]],
];
const CASES = BOUNDARIES.flatMap(([name, nths]) =>
	nths.flatMap((nth) =>
		(["before", "mid", "after"] as const).map((phase) => ({
			name,
			nth,
			phase,
		})),
	),
);

describe("kill -9 at every write boundary of a scripted turn", () => {
	it("loses nothing acknowledged, never corrupts, and recovers the turn", async () => {
		const failures: string[] = [];
		const results = await Promise.all(
			CASES.map(async ({ name, nth, phase }, index) => {
				const dir = path.join(base, `b-${index}`);
				const run = await child(dir, "script", `${name}:${phase}:${nth}`);
				return { name, nth, phase, dir, run };
			}),
		);
		let killed = 0;
		for (const { name, nth, phase, dir, run } of results) {
			const label = `${name}:${phase}:${nth}`;
			if (!killedItself(run)) {
				failures.push(`${label}: not killed (${run.signal ?? run.code})`);
				continue;
			}
			killed++;
			const seen = acks(run.stdout);
			const acked = seen.at(-1)?.items ?? 0;
			const state = inspect(dir, "C");
			if (state.integrity !== "ok")
				failures.push(`${label}: integrity ${state.integrity}`);
			if (state.undecryptable) failures.push(`${label}: undecryptable records`);
			if (!state.contiguous)
				failures.push(`${label}: positions not contiguous`);
			if (state.items < acked)
				failures.push(
					`${label}: lost acknowledged items (${state.items} < ${acked})`,
				);
			if (state.items - acked > 1)
				failures.push(
					`${label}: more than the one in-flight item (${state.items} vs ${acked})`,
				);
			// The checkpoint's messages are all or none.
			if (![0, 1, 12, 13].includes(state.messages))
				failures.push(`${label}: torn messages (${state.messages})`);
			if (
				seen.some((entry) => entry.label === "checkpoint") &&
				state.messages < 12
			)
				failures.push(`${label}: acknowledged checkpoint lost its messages`);
			// Recovery on the next launch.
			const finalized =
				seen.some((entry) => entry.label === "finalize") ||
				(name === "finalize" && phase === "after");
			const recovered = state.store.recoverOrphans("next-launch");
			const turn = state.store.turns()[0];
			if (finalized) {
				if (turn?.state !== "completed")
					failures.push(`${label}: finalized turn is ${turn?.state}`);
			} else if (turn) {
				if (turn.state !== "interrupted" || recovered.turns !== 1)
					failures.push(`${label}: orphan not recovered (${turn.state})`);
			} else if (acked > 0) failures.push(`${label}: items without a turn`);
			// An unanswered tool call is closed as interrupted, never replayed.
			const started = seen.some((entry) => entry.label === "tool-start");
			const answered =
				seen.some((entry) => entry.label === "tool-complete") ||
				(name === "journal" && nth === 2 && phase === "after");
			if (started && !answered && !finalized) {
				if (recovered.interruptedCalls !== 1)
					failures.push(`${label}: tool call not interrupted`);
				const next = state.store.claimCall("C", "call-1", "next-launch");
				if (next.kind !== "done")
					failures.push(`${label}: tool call would be replayed`);
			}
			if (state.store.integrity() !== "ok")
				failures.push(`${label}: integrity after recovery`);
			state.store.close();
		}
		expect(killed).toBe(CASES.length);
		expect(failures).toEqual([]);
	}, 180_000);

	it("a script that is not killed finishes with the whole turn", async () => {
		const dir = path.join(base, "whole");
		const run = await child(dir, "script");
		expect(run.code).toBe(0);
		const state = inspect(dir, "C");
		expect(state.items).toBe(acks(run.stdout).at(-1)?.items);
		expect(state.turns[0]?.state).toBe("completed");
		expect(state.integrity).toBe("ok");
		state.store.close();
	}, 60_000);
});

describe("random kills of a continuous writer", () => {
	it("never loses an acknowledged item or corrupts", async () => {
		const runs = await Promise.all(
			Array.from({ length: 24 }, (_, index) => {
				const dir = path.join(base, `r-${index}`);
				return child(
					dir,
					"loop",
					undefined,
					3 + Math.floor(Math.random() * 40),
				).then((run) => ({ dir, run }));
			}),
		);
		const failures: string[] = [];
		let withData = 0;
		for (const { dir, run } of runs) {
			const acked = acks(run.stdout).at(-1)?.items ?? 0;
			if (!fs.existsSync(path.join(dir, "chats.db"))) continue;
			const state = inspect(dir, "L");
			if (acked > 1) withData++;
			if (state.integrity !== "ok")
				failures.push(`integrity ${state.integrity}`);
			if (state.undecryptable) failures.push("undecryptable");
			if (!state.contiguous) failures.push("not contiguous");
			if (state.items < acked)
				failures.push(`lost acked ${state.items} < ${acked}`);
			if (state.items - acked > 1)
				failures.push(`unacked surplus ${state.items - acked}`);
			state.store.close();
		}
		expect(withData).toBeGreaterThan(12);
		expect(failures).toEqual([]);
	}, 120_000);
});

describe("a WAL cut short (a torn tail write)", () => {
	it("keeps exactly the committed prefix and a sound database", async () => {
		const live = path.join(base, "wal-live");
		const run = await child(live, "script", "item-append:mid:10");
		expect(killedItself(run)).toBe(true);
		const wal = path.join(live, "chats.db-wal");
		const size = fs.existsSync(wal) ? fs.statSync(wal).size : 0;
		expect(size).toBeGreaterThan(0);
		let previous = 0;
		for (const fraction of [0.25, 0.5, 0.75, 0.99]) {
			const copy = path.join(base, `wal-${fraction}`);
			fs.mkdirSync(copy);
			fs.copyFileSync(path.join(live, "chats.db"), path.join(copy, "chats.db"));
			fs.copyFileSync(wal, path.join(copy, "chats.db-wal"));
			fs.truncateSync(
				path.join(copy, "chats.db-wal"),
				Math.floor(size * fraction),
			);
			const state = inspect(copy, "C");
			expect(state.integrity).toBe("ok");
			expect(state.undecryptable).toBe(0);
			expect(state.contiguous).toBe(true);
			// A longer WAL never holds less.
			expect(state.items).toBeGreaterThanOrEqual(previous);
			previous = state.items;
			state.store.close();
		}
		expect(previous).toBeGreaterThan(0);
	}, 60_000);
});
