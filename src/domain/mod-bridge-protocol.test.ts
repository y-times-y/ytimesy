import { describe, expect, it } from "vitest";
import {
	checkModCall,
	modCrashDecision,
	parseFrameMessage,
} from "./mod-bridge-protocol";
import { parseModManifest, type WebModManifest } from "./mod-manifest";

function manifest(extra: Record<string, unknown> = {}): WebModManifest {
	const parsed = parseModManifest({
		id: "demo",
		name: "Demo",
		version: "1.0.0",
		api: 1,
		main: "main.js",
		slots: [{ type: "status.item", id: "cost", title: "Cost" }],
		...extra,
	});
	if (!parsed.ok || parsed.manifest.kind !== "mod")
		throw new Error(JSON.stringify(parsed));
	return parsed.manifest;
}

describe("parseFrameMessage", () => {
	it("reads calls and lifecycle messages, and nothing else", () => {
		expect(
			parseFrameMessage({ ytimesyMod: 1, id: 3, method: "chat.read" }),
		).toEqual({ kind: "call", id: 3, method: "chat.read", params: {} });
		expect(parseFrameMessage({ ytimesyMod: 1, type: "ready" })).toEqual({
			kind: "ready",
		});
		expect(
			parseFrameMessage({ ytimesyMod: 1, type: "crash", message: "boom" }),
		).toEqual({ kind: "crash", message: "boom" });
		expect(
			parseFrameMessage({ ytimesyMod: 1, type: "resize", height: 120 }),
		).toEqual({
			kind: "resize",
			height: 120,
		});
		expect(parseFrameMessage({ method: "chat.read", id: 1 })).toBeNull();
		expect(parseFrameMessage("chat.read")).toBeNull();
		expect(
			parseFrameMessage({ ytimesyMod: 1, id: "x", method: "a" }),
		).toBeNull();
	});
});

describe("checkModCall: a mod can do only what its manifest declares", () => {
	it("refuses every capability the mod did not ask for", () => {
		const bare = manifest();
		for (const method of [
			"chat.read",
			"composer.insert",
			"chat.send",
			"storage.get",
			"net.fetch",
		]) {
			const checked = checkModCall(bare, method, {
				text: "x",
				key: "k",
				url: "https://a.com",
			});
			expect(checked.ok, method).toBe(false);
		}
	});

	it("allows a declared capability with well-formed input", () => {
		const reader = manifest({
			capabilities: ["chat.read", "composer.insert", "storage"],
		});
		expect(checkModCall(reader, "chat.read", {})).toEqual({
			ok: true,
			call: { method: "chat.read" },
		});
		expect(checkModCall(reader, "composer.insert", { text: "hi" })).toEqual({
			ok: true,
			call: { method: "composer.insert", text: "hi" },
		});
		expect(
			checkModCall(reader, "storage.set", { key: "a", value: "b" }),
		).toEqual({
			ok: true,
			call: { method: "storage.set", key: "a", value: "b" },
		});
		expect(checkModCall(reader, "composer.insert", { text: 5 }).ok).toBe(false);
	});

	it("lets the network reach only the listed hosts, over https", () => {
		const net = manifest({ capabilities: ["net"], net: ["api.github.com"] });
		expect(
			checkModCall(net, "net.fetch", {
				url: "https://api.github.com/repos/a/b",
			}),
		).toMatchObject({
			ok: true,
			call: { method: "net.fetch", host: "api.github.com" },
		});
		expect(
			checkModCall(net, "net.fetch", { url: "https://evil.example/x" }),
		).toEqual({
			ok: false,
			reason: "evil.example is not in this mod's list of sites",
		});
		expect(
			checkModCall(net, "net.fetch", { url: "http://api.github.com/" }).ok,
		).toBe(false);
		expect(
			checkModCall(net, "net.fetch", {
				url: "https://api.github.com.evil.example/",
			}).ok,
		).toBe(false);
		expect(
			checkModCall(net, "net.fetch", { url: "https://x@api.github.com/" }).ok,
		).toBe(false);
	});

	it("sets status text only on the mod's own status item, short and plain", () => {
		const mod = manifest();
		expect(
			checkModCall(mod, "status.set", { slot: "cost", text: "$0.02" }),
		).toEqual({
			ok: true,
			call: { method: "status.set", slot: "cost", text: "$0.02" },
		});
		expect(
			checkModCall(mod, "status.set", { slot: "other", text: "x" }).ok,
		).toBe(false);
		const long = checkModCall(mod, "status.set", {
			slot: "cost",
			text: "x".repeat(200),
		});
		expect(
			long.ok && long.call.method === "status.set" && long.call.text.length,
		).toBe(40);
	});

	it("refuses a method nobody defined", () => {
		expect(checkModCall(manifest(), "fs.read", {})).toEqual({
			ok: false,
			reason: "fs.read is not part of the mod API",
		});
	});

	it("bounds what a mod can send or store", () => {
		const mod = manifest({ capabilities: ["chat.send", "storage"] });
		expect(
			checkModCall(mod, "chat.send", { text: "x".repeat(20_001) }).ok,
		).toBe(false);
		expect(
			checkModCall(mod, "storage.set", { key: "k", value: "x".repeat(64_001) })
				.ok,
		).toBe(false);
	});
});

describe("modCrashDecision", () => {
	it("goes back at once when the mod crashes while loading", () => {
		expect(modCrashDecision([{ at: 1000, phase: "load" }], 1000)).toBe(
			"revert",
		);
	});
	it("keeps a mod that crashed once while running, goes back on the third crash in a minute", () => {
		expect(modCrashDecision([{ at: 1000, phase: "run" }], 1000)).toBe("keep");
		const three = [
			{ at: 1000, phase: "run" as const },
			{ at: 20_000, phase: "run" as const },
			{ at: 40_000, phase: "run" as const },
		];
		expect(modCrashDecision(three, 40_000)).toBe("revert");
		expect(modCrashDecision(three, 70_000)).toBe("keep");
	});
});
