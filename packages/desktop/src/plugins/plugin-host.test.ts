import { fork } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createDataHub, type DataHubEvent } from "./data-hub";
import { createPluginHost, type PluginProcess } from "./plugin-host";
import type { FromPlugin } from "./plugin-protocol";

/** The real worker in a real separate process (plain Node here; an Electron utility process in the app). */
const WORKER = path.join(import.meta.dirname, "plugin-worker.ts");
const spawned: ReturnType<typeof fork>[] = [];
function spawn(): PluginProcess {
	const child = fork(WORKER, [], {
		execArgv: ["--import", "tsx"],
		stdio: "ignore",
	});
	spawned.push(child);
	return {
		postMessage: (message) => child.send(message),
		onMessage: (listener) =>
			child.on("message", (message) => listener(message as FromPlugin)),
		onExit: (listener) => child.on("exit", (code) => listener(code)),
		kill: () => child.kill("SIGKILL"),
	};
}

let dir = "";
const plugin = (name: string, code: string) => {
	dir ||= mkdtempSync(path.join(tmpdir(), "plugins-"));
	const file = path.join(dir, `${name}.cjs`);
	writeFileSync(file, code);
	return file;
};
afterEach(() => {
	for (const child of spawned.splice(0)) child.kill("SIGKILL");
	if (dir) rmSync(dir, { recursive: true, force: true });
	dir = "";
});

const ECHO = `exports.activate = (ytimesy) => {
	ytimesy.tools.register({
		name: "echo",
		description: "Says it back",
		inputSchema: { type: "object", properties: { text: { type: "string" } } },
		run: async ({ text }) => "echo " + text + " pid " + process.pid,
	});
};`;

describe("the plugin host", () => {
	it("runs a plugin in its own process and its tool answers", async () => {
		const host = createPluginHost({ spawn, timeouts: { activate: 60_000 } });
		expect(await host.start("echo", plugin("echo", ECHO))).toMatchObject({
			state: "running",
		});
		expect(host.tools().map((tool) => tool.name)).toEqual(["plugin_echo_echo"]);
		const answer = await host.call("plugin_echo_echo", { text: "hi" });
		expect(answer).toMatch(/^echo hi pid \d+$/);
		expect(answer).not.toContain(` ${process.pid}`);
		host.stopAll();
	}, 90_000);

	it("a plugin that throws while starting is marked failed, with the reason", async () => {
		const host = createPluginHost({ spawn, timeouts: { activate: 60_000 } });
		const state = await host.start(
			"bad",
			plugin(
				"bad",
				`exports.activate = () => { throw new Error("no config"); };`,
			),
		);
		expect(state).toEqual({ state: "failed", message: "no config" });
		expect(host.tools()).toEqual([]);
	}, 90_000);

	it("a crash in one plugin fails only its own calls; the others keep working", async () => {
		const host = createPluginHost({ spawn, timeouts: { activate: 60_000 } });
		await host.start("echo", plugin("echo", ECHO));
		await host.start(
			"crashy",
			plugin(
				"crashy",
				`exports.activate = (y) => y.tools.register({ name: "boom", run: () => { setTimeout(() => process.exit(3)); return new Promise(() => {}); } });`,
			),
		);
		await expect(host.call("plugin_crashy_boom", {})).rejects.toThrow(
			/stopped: its process ended/,
		);
		expect(host.state("crashy")).toMatchObject({ state: "failed" });
		expect(await host.call("plugin_echo_echo", { text: "still" })).toMatch(
			/^echo still/,
		);
		host.stopAll();
	}, 90_000);

	it("a tool that hangs hits the time limit and its plugin is stopped", async () => {
		const host = createPluginHost({
			spawn,
			timeouts: { activate: 60_000, call: 500 },
		});
		await host.start(
			"slow",
			plugin(
				"slow",
				`exports.activate = (y) => y.tools.register({ name: "wait", run: () => new Promise(() => {}) });`,
			),
		);
		await expect(host.call("plugin_slow_wait", {})).rejects.toThrow(
			/did not answer in 1 s/,
		);
		expect(host.state("slow")).toMatchObject({
			state: "failed",
			message: "it did not answer in time",
		});
	}, 90_000);

	it("a plugin that never starts is stopped after the start limit", async () => {
		const host = createPluginHost({ spawn, timeouts: { activate: 800 } });
		const state = await host.start(
			"stuck",
			plugin("stuck", `exports.activate = () => new Promise(() => {});`),
		);
		expect(state).toEqual({
			state: "failed",
			message: "it did not start in time",
		});
	}, 90_000);

	it("turn hooks reach the plugins that listen, and a failing hook is ignored", async () => {
		const marker = path.join(mkdtempSync(path.join(tmpdir(), "hook-")), "seen");
		const host = createPluginHost({ spawn, timeouts: { activate: 60_000 } });
		await host.start(
			"listener",
			plugin(
				"listener",
				`const fs = require("node:fs"); exports.activate = (y) => { y.hooks.on("turn.finished", (d) => fs.writeFileSync(${JSON.stringify(marker)}, d.chatId)); y.hooks.on("turn.started", () => { throw new Error("x"); }); };`,
			),
		);
		host.hook("turn.started", {});
		host.hook("turn.finished", { chatId: "c1" });
		const { readFileSync, existsSync } = await import("node:fs");
		// The file exists, empty, a moment before its text is written.
		const seen = () => (existsSync(marker) ? readFileSync(marker, "utf8") : "");
		for (let i = 0; i < 50 && !seen(); i++)
			await new Promise((r) => setTimeout(r, 100));
		expect(seen()).toBe("c1");
		expect(host.state("listener")).toMatchObject({ state: "running" });
		host.stopAll();
	}, 90_000);

	it("turning a plugin off fails its waiting calls and ends its process", async () => {
		const host = createPluginHost({ spawn, timeouts: { activate: 60_000 } });
		await host.start(
			"slow",
			plugin(
				"slow",
				`exports.activate = (y) => y.tools.register({ name: "wait", run: () => new Promise(() => {}) });`,
			),
		);
		const waiting = host.call("plugin_slow_wait", {});
		host.stop("slow");
		await expect(waiting).rejects.toThrow(/turned off/);
		expect(host.state("slow")).toEqual({ state: "stopped" });
	}, 90_000);

	describe("live data for panels", () => {
		function withHub() {
			const events: DataHubEvent[] = [];
			const data = createDataHub({ onEvent: (event) => events.push(event) });
			const host = createPluginHost({
				spawn,
				data,
				timeouts: { activate: 60_000, call: 3000 },
			});
			return { host, data, events };
		}
		const waitFor = async (ready: () => boolean) => {
			for (let i = 0; i < 60 && !ready(); i++)
				await new Promise((r) => setTimeout(r, 100));
			expect(ready()).toBe(true);
		};
		const COUNTER = `let n = 0;
exports.activate = (y) => {
	y.data.publish("count", { n });
	y.data.handle("bump", (args) => ({ n: ++n, by: args && args.by }));
	y.data.handle("boom", () => { throw new Error("nope"); });
	y.data.handle("huge", () => "x".repeat(300 * 1024));
	y.tools.register({ name: "flood", description: "", run: () => {
		const out = [];
		for (let i = 0; i < 12; i++) { try { y.data.publish("flood", i); out.push("ok"); } catch (e) { out.push(e.message); } }
		return out.join("|");
	} });
	y.tools.register({ name: "badkey", description: "", run: () => { try { y.data.publish("../x", 1); } catch (e) { return e.message; } return "no error"; } });
	y.tools.register({ name: "big", description: "", run: () => { try { y.data.publish("big", "x".repeat(300 * 1024)); } catch (e) { return e.message; } return "no error"; } });
	y.tools.register({ name: "undef", description: "", run: () => { try { y.data.publish("u", undefined); } catch (e) { return e.message; } return "no error"; } });
	y.tools.register({ name: "die", description: "", run: () => { setTimeout(() => process.exit(3)); return new Promise(() => {}); } });
};`;

		it("publishes JSON to the hub and answers a handler", async () => {
			const { host, data } = withHub();
			await host.start("pr-checks", plugin("counter", COUNTER));
			await waitFor(() => data.get("pr-checks", "count") !== null);
			expect(data.get("pr-checks", "count")?.value).toEqual({ n: 0 });
			expect(await host.dataCall("pr-checks", "bump", { by: 2 })).toEqual({
				n: 1,
				by: 2,
			});
			host.stopAll();
		}, 90_000);

		it("refuses what a plugin has no handler for, and what throws or answers too much, without stopping it", async () => {
			const { host } = withHub();
			await host.start("pr-checks", plugin("counter", COUNTER));
			await expect(host.dataCall("pr-checks", "missing", null)).rejects.toThrow(
				/no handler/,
			);
			await expect(host.dataCall("pr-checks", "boom", null)).rejects.toThrow(
				/nope/,
			);
			await expect(host.dataCall("pr-checks", "huge", null)).rejects.toThrow(
				/256 KB/,
			);
			expect(host.state("pr-checks")).toMatchObject({ state: "running" });
			await expect(host.dataCall("other", "bump", null)).rejects.toThrow(
				/not running/,
			);
			host.stopAll();
		}, 90_000);

		it("limits keys, size, JSON and rate inside the plugin", async () => {
			const { host } = withHub();
			await host.start("pr-checks", plugin("counter", COUNTER));
			const run = (tool: string) => host.call(`plugin_pr_checks_${tool}`, {});
			expect(await run("badkey")).toMatch(/data key/);
			expect(await run("big")).toMatch(/256 KB/);
			expect(await run("undef")).toMatch(/JSON/);
			const flood = (await run("flood")).split("|");
			expect(
				flood.filter((item) => item === "ok").length,
			).toBeGreaterThanOrEqual(9);
			expect(flood.at(-1)).toMatch(/limited to 10 a second/);
			host.stopAll();
		}, 90_000);

		it("clears the data and tells panels when the plugin crashes or is stopped", async () => {
			const { host, data, events } = withHub();
			await host.start("pr-checks", plugin("counter", COUNTER));
			await waitFor(() => data.get("pr-checks", "count") !== null);
			await expect(host.call("plugin_pr_checks_die", {})).rejects.toThrow();
			expect(data.get("pr-checks", "count")).toBeNull();
			expect(events.at(-1)).toEqual({
				plugin: "pr-checks",
				key: "count",
				data: null,
			});
			await expect(host.dataCall("pr-checks", "bump", null)).rejects.toThrow(
				/not running/,
			);
			await host.start("pr-checks", plugin("counter", COUNTER));
			await waitFor(() => data.get("pr-checks", "count") !== null);
			host.stop("pr-checks");
			expect(data.get("pr-checks", "count")).toBeNull();
		}, 90_000);

		it("a handler that never answers stops the plugin and rejects, never hangs", async () => {
			const { host, data } = withHub();
			await host.start(
				"slow",
				plugin(
					"slowdata",
					`exports.activate = (y) => { y.data.publish("k", 1); y.data.handle("wait", () => new Promise(() => {})); };`,
				),
			);
			await waitFor(() => data.get("slow", "k") !== null);
			await expect(host.dataCall("slow", "wait", null)).rejects.toThrow(
				/did not answer/,
			);
			expect(host.state("slow")).toMatchObject({ state: "failed" });
			expect(data.get("slow", "k")).toBeNull();
		}, 90_000);
	});
});
