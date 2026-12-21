import { describe, expect, it } from "vitest";
import { checkModCall } from "./mod-bridge-protocol";
import { MOD_DATA_LIMITS, ModDataError, pluginDataCode } from "./mod-data";
import { parseModManifest } from "./mod-manifest";
import type { PluginView } from "./mods-bridge";

const plugin = (state: PluginView["state"]): PluginView => ({
	folder: "pr-checks",
	name: "PR checks",
	version: "1.0.0",
	description: "",
	trusted: true,
	state,
	message: null,
	tools: [],
});
const base = {
	id: "pr-panel",
	name: "PR panel",
	version: "1.0.0",
	api: 2,
	slots: [{ type: "panel.tab", id: "p", title: "PRs", entry: "p.html" }],
};
const manifest = (extra: Record<string, unknown>) => {
	const parsed = parseModManifest({ ...base, ...extra });
	if (!parsed.ok || parsed.manifest.kind !== "mod")
		throw new Error(JSON.stringify(parsed));
	return parsed.manifest;
};

describe("data.read in the manifest", () => {
	it("reads the plugin ids a mod names", () => {
		expect(
			manifest({ capabilities: ["data.read"], data: ["pr-checks"] }).data,
		).toEqual(["pr-checks"]);
	});
	it("needs the capability and the list together, and valid ids", () => {
		for (const extra of [
			{ capabilities: ["data.read"] },
			{ data: ["pr-checks"] },
			{ capabilities: ["data.read"], data: ["../x"] },
			{ capabilities: ["data.read"], data: [5] },
			{
				capabilities: ["data.read"],
				data: Array.from({ length: 9 }, (_, i) => `p${i}`),
			},
		])
			expect(
				parseModManifest({ ...base, ...extra }).ok,
				JSON.stringify(extra),
			).toBe(false);
	});
	it("defaults to no plugins for a mod written before", () => {
		expect(manifest({}).data).toEqual([]);
	});
});

describe("checkModCall for data", () => {
	const mod = manifest({ capabilities: ["data.read"], data: ["pr-checks"] });
	it("allows get, subscribe, unsubscribe and call on a listed plugin", () => {
		for (const [method, params] of [
			["data.get", { plugin: "pr-checks", key: "checks" }],
			["data.subscribe", { plugin: "pr-checks", key: "checks" }],
			["data.unsubscribe", { plugin: "pr-checks", key: "checks" }],
			["data.call", { plugin: "pr-checks", name: "refresh", args: { n: 1 } }],
		] as const)
			expect(checkModCall(mod, method, params).ok, method).toBe(true);
	});
	it("refuses a mod without the capability", () => {
		const without = manifest({});
		const checked = checkModCall(without, "data.get", {
			plugin: "pr-checks",
			key: "checks",
		});
		expect(checked).toEqual({
			ok: false,
			reason: 'this mod did not ask for "data.read"',
			code: "no-capability",
		});
	});
	it("refuses a plugin the manifest does not list", () => {
		const checked = checkModCall(mod, "data.get", {
			plugin: "other",
			key: "checks",
		});
		expect(checked).toMatchObject({ ok: false, code: "plugin-not-listed" });
	});
	it("refuses bad keys, names and oversized arguments", () => {
		for (const params of [
			{ plugin: "pr-checks", key: "../etc" },
			{ plugin: "pr-checks", key: "_a" },
			{ plugin: "pr-checks", key: 5 },
			{ plugin: "pr-checks", key: "x".repeat(65) },
		])
			expect(
				checkModCall(mod, "data.get", params),
				JSON.stringify(params),
			).toMatchObject({
				ok: false,
				code: "bad-request",
			});
		expect(
			checkModCall(mod, "data.call", {
				plugin: "pr-checks",
				name: "refresh",
				args: "x".repeat(MOD_DATA_LIMITS.maxArgsBytes + 1),
			}),
		).toMatchObject({ ok: false, code: "bad-request" });
		expect(
			checkModCall(mod, "data.call", { plugin: "pr-checks", name: "Bad Name" }),
		).toMatchObject({ ok: false, code: "bad-request" });
	});
});

describe("pluginDataCode", () => {
	it("is a typed answer for every state", () => {
		expect(pluginDataCode(undefined, "pr-checks")).toBe("needs-desktop");
		expect(pluginDataCode([], "pr-checks")).toBe("plugin-not-installed");
		expect(pluginDataCode([plugin("blocked")], "pr-checks")).toBe(
			"plugin-not-allowed",
		);
		for (const state of ["off", "starting", "failed", "stopped"] as const)
			expect(pluginDataCode([plugin(state)], "pr-checks")).toBe(
				"plugin-not-running",
			);
		expect(pluginDataCode([plugin("running")], "pr-checks")).toBeNull();
	});
	it("an error carries its code", () => {
		expect(new ModDataError("needs-desktop").code).toBe("needs-desktop");
		expect(new ModDataError("plugin-error", "boom").message).toContain("boom");
	});
});
