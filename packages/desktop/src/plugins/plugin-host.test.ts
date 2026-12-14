import { fork } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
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
		for (let i = 0; i < 50 && !existsSync(marker); i++)
			await new Promise((r) => setTimeout(r, 100));
		expect(readFileSync(marker, "utf8")).toBe("c1");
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
});
