import net from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const load = () => import("./claude-reach");
beforeEach(() => vi.resetModules());
afterEach(() => vi.useRealTimers());

async function watched(answers: boolean[]) {
	vi.useFakeTimers();
	const { watchReach } = await load();
	const state = { waiting: true, heardAt: Date.now(), asked: 0 };
	const said: boolean[] = [];
	const watch = watchReach({
		probe: async () => {
			state.asked++;
			return answers.shift() ?? true;
		},
		waiting: () => state.waiting,
		heardAt: () => state.heardAt,
		changed: (gone) => said.push(gone),
	});
	await vi.advanceTimersByTimeAsync(0);
	const seconds = async (count: number) => {
		for (let i = 0; i < count; i++) {
			await vi.advanceTimersByTimeAsync(1_000);
			watch.tick();
			await vi.advanceTimersByTimeAsync(0);
		}
	};
	return { state, said, seconds };
}

describe("whether this computer reaches Claude", () => {
	it("says nothing about a slow answer while the connection works", async () => {
		const { said, seconds, state } = await watched([]);
		await seconds(120);
		expect(state.asked).toBeGreaterThan(3);
		expect(said).not.toContain(true);
	});

	it("says it after two failures in a row, and when it is back", async () => {
		const { said, seconds } = await watched([true, false, true, false, false]);
		await seconds(13);
		expect(said).not.toContain(true);
		await seconds(15);
		expect(said.indexOf(true)).toBeGreaterThan(0);
		await seconds(5);
		expect(said.at(-1)).toBe(false);
	});

	it("does not ask while Claude Code talks, or works on something else", async () => {
		const { seconds, state } = await watched([true]);
		await seconds(8);
		state.heardAt = Date.now();
		await seconds(8);
		state.waiting = false;
		await seconds(60);
		expect(state.asked).toBe(1);
	});

	it("claims nothing on a network that never let it through", async () => {
		const { said, seconds } = await watched(Array(60).fill(false));
		await seconds(60);
		expect(said).toEqual([]);
	});

	it("measures nothing where Claude Code takes another road", async () => {
		const { claudeReachProbe } = await load();
		expect(claudeReachProbe({})).not.toBeNull();
		for (const env of [
			{ ANTHROPIC_BASE_URL: "http://x" },
			{ HTTPS_PROXY: "http://x" },
			{ YTIMESY_CLAUDE_BIN: "/x" },
		])
			expect(claudeReachProbe(env)).toBeNull();
	});

	it("opens a real connection, and gives up on one that does not answer", async () => {
		const { connects } = await load();
		const server = net
			.createServer((socket) => setTimeout(() => socket.destroy(), 400))
			.listen(0, "127.0.0.1");
		await new Promise((done) => server.once("listening", done));
		const { port } = server.address() as net.AddressInfo;
		expect(await connects(`http://127.0.0.1:${port}`)).toBe(true);
		// Connected, but never a handshake: the way a dead network looks to TLS.
		expect(await connects(`https://127.0.0.1:${port}`, 200)).toBe(false);
		await new Promise((done) => server.close(done));
		expect(await connects(`http://127.0.0.1:${port}`)).toBe(false);
	});
});
