import { describe, expect, it } from "vitest";
import {
	MOD_API_VERSION,
	MOD_CAPABILITIES,
	MOD_EVENTS,
	MOD_ICONS,
	MOD_SLOT_TYPES,
	modApiCompatible,
	parseModManifest,
} from "./mod-manifest";

const valid = {
	id: "pr-checklist",
	name: "PR checklist",
	version: "1.0.0",
	api: 1,
	description: "A checklist tab for pull requests.",
	capabilities: ["storage"],
	slots: [
		{ type: "panel.tab", id: "list", title: "Checklist", entry: "panel.html" },
	],
};

describe("parseModManifest", () => {
	it("accepts a complete manifest and fills the defaults", () => {
		const parsed = parseModManifest(valid);
		expect(parsed.ok).toBe(true);
		if (!parsed.ok) return;
		expect(parsed.manifest).toMatchObject({
			id: "pr-checklist",
			kind: "mod",
			capabilities: ["storage"],
			net: [],
			events: [],
		});
	});

	it("names every problem instead of throwing", () => {
		const parsed = parseModManifest({
			id: "Bad Id!",
			name: "",
			version: "one",
			api: 1,
			slots: [],
		});
		expect(parsed.ok).toBe(false);
		if (parsed.ok) return;
		expect(parsed.problems.join("\n")).toMatch(/id/);
		expect(parsed.problems.join("\n")).toMatch(/name/);
		expect(parsed.problems.join("\n")).toMatch(/version/);
		expect(parsed.problems.join("\n")).toMatch(/slot/);
	});

	it("refuses a capability it does not know", () => {
		const parsed = parseModManifest({
			...valid,
			capabilities: ["files"],
		});
		expect(parsed.ok).toBe(false);
	});

	it("needs at least one host when a mod asks for the network, and only plain host names", () => {
		expect(parseModManifest({ ...valid, capabilities: ["net"] }).ok).toBe(
			false,
		);
		expect(
			parseModManifest({
				...valid,
				capabilities: ["net"],
				net: ["https://api.github.com/x"],
			}).ok,
		).toBe(false);
		const ok = parseModManifest({
			...valid,
			capabilities: ["net"],
			net: ["API.GitHub.com"],
		});
		expect(ok.ok && ok.manifest.kind === "mod" && ok.manifest.net).toEqual([
			"api.github.com",
		]);
	});

	it("refuses hosts listed without the net capability", () => {
		expect(parseModManifest({ ...valid, net: ["example.com"] }).ok).toBe(false);
	});

	it("needs a page file for slots that show a page, and keeps paths inside the mod", () => {
		expect(
			parseModManifest({
				...valid,
				slots: [{ type: "panel.tab", id: "a", title: "A" }],
			}).ok,
		).toBe(false);
		expect(
			parseModManifest({
				...valid,
				slots: [
					{ type: "panel.tab", id: "a", title: "A", entry: "../secret.html" },
				],
			}).ok,
		).toBe(false);
		expect(parseModManifest({ ...valid, main: "/etc/passwd" }).ok).toBe(false);
	});

	it("needs a logic file for slots that run code without a page", () => {
		const slots = [
			{ type: "composer.command", id: "s", name: "standup", title: "Standup" },
		];
		expect(parseModManifest({ ...valid, slots }).ok).toBe(false);
		expect(parseModManifest({ ...valid, slots, main: "main.js" }).ok).toBe(
			true,
		);
	});

	it("refuses two slots with one id, and slash commands with spaces", () => {
		expect(
			parseModManifest({
				...valid,
				main: "main.js",
				slots: [
					{ type: "status.item", id: "a", title: "A" },
					{ type: "message.action", id: "a", title: "B" },
				],
			}).ok,
		).toBe(false);
		expect(
			parseModManifest({
				...valid,
				main: "main.js",
				slots: [
					{ type: "composer.command", id: "a", name: "stand up", title: "A" },
				],
			}).ok,
		).toBe(false);
	});

	it("accepts only the turn events it knows", () => {
		expect(
			parseModManifest({ ...valid, main: "main.js", events: ["turn.finished"] })
				.ok,
		).toBe(true);
		expect(
			parseModManifest({ ...valid, main: "main.js", events: ["keypress"] }).ok,
		).toBe(false);
		expect(
			parseModManifest({
				...valid,
				slots: [{ type: "theme", id: "t", title: "T", entry: "t.css" }],
				events: ["turn.finished"],
			}).ok,
		).toBe(false);
	});

	it("reads a full-access plugin: a Node entry and no page slots", () => {
		const parsed = parseModManifest({
			id: "test-runner",
			name: "Test runner",
			version: "0.1.0",
			api: 1,
			kind: "plugin",
			node: "plugin.js",
		});
		expect(parsed.ok && parsed.manifest.kind).toBe("plugin");
		expect(
			parseModManifest({
				id: "x",
				name: "X",
				version: "0.1.0",
				api: 1,
				kind: "plugin",
			}).ok,
		).toBe(false);
	});

	it("rejects a manifest that is not an object", () => {
		expect(parseModManifest(null).ok).toBe(false);
		expect(parseModManifest("{}").ok).toBe(false);
	});
});

describe("modApiCompatible", () => {
	it("loads the current API version and refuses newer or unknown ones", () => {
		expect(modApiCompatible(MOD_API_VERSION)).toBe(true);
		expect(modApiCompatible(MOD_API_VERSION + 1)).toBe(false);
		expect(modApiCompatible(0)).toBe(false);
	});
	it("parsing refuses an API version this app cannot run, with a short reason", () => {
		const parsed = parseModManifest({ ...valid, api: MOD_API_VERSION + 1 });
		expect(parsed.ok).toBe(false);
		if (!parsed.ok) expect(parsed.problems[0]).toMatch(/newer/);
	});
});

describe("backgrounds, page events and icons", () => {
	it("accepts a background slot that names its page", () => {
		const parsed = parseModManifest({
			...valid,
			slots: [
				{ type: "background", id: "sky", title: "Sky", entry: "sky.html" },
			],
		});
		expect(parsed.ok).toBe(true);
		if (parsed.ok && parsed.manifest.kind === "mod")
			expect(parsed.manifest.slots[0]).toEqual({
				type: "background",
				id: "sky",
				title: "Sky",
				entry: "sky.html",
			});
	});
	it("refuses a background without a page", () => {
		const parsed = parseModManifest({
			...valid,
			slots: [{ type: "background", id: "sky", title: "Sky" }],
		});
		expect(parsed.ok).toBe(false);
	});
	it("lets a mod with only pages hear turn events (no logic file needed)", () => {
		const parsed = parseModManifest({
			...valid,
			events: ["turn.started", "turn.finished"],
		});
		expect(parsed.ok).toBe(true);
	});
	it("still refuses events for a mod with neither pages nor a logic file", () => {
		const parsed = parseModManifest({
			...valid,
			slots: [{ type: "theme", id: "t", title: "T", entry: "t.css" }],
			events: ["turn.finished"],
		});
		expect(parsed.ok).toBe(false);
	});
	it("takes an icon for a button from the app's own set, and refuses any other", () => {
		const button = (icon: unknown) =>
			parseModManifest({
				...valid,
				main: "main.js",
				slots: [{ type: "composer.action", id: "b", title: "B", icon }],
			});
		const ok = button("sparkles");
		expect(ok.ok).toBe(true);
		if (ok.ok && ok.manifest.kind === "mod")
			expect(ok.manifest.slots[0]).toMatchObject({ icon: "sparkles" });
		expect(MOD_ICONS).toContain("sparkles");
		const bad = button("<svg>");
		expect(bad.ok).toBe(false);
		if (!bad.ok) expect(bad.problems.join(" ")).toMatch(/icon/);
	});
});

describe("the public lists", () => {
	it("pins the slot types, capabilities and events (the mod API, version 2 adds to version 1)", () => {
		expect([...MOD_SLOT_TYPES]).toEqual([
			"panel.tab",
			"sidebar.section",
			"composer.action",
			"composer.command",
			"message.action",
			"status.item",
			"theme",
			"reply.block",
			"page",
			"command.palette",
			"thread.badge",
			"thread.action",
			"selection.action",
			"overlay",
			"composer.menu",
			"background",
			"part",
		]);
		expect([...MOD_CAPABILITIES]).toEqual([
			"chat.read",
			"composer.insert",
			"chat.send",
			"storage",
			"net",
			"threads.read",
			"files.read",
			"data.read",
		]);
		expect([...MOD_EVENTS]).toEqual([
			"turn.started",
			"turn.finished",
			"message.sent",
		]);
	});

	it("still loads a mod written for api 1", () => {
		expect(modApiCompatible(1)).toBe(true);
		expect(parseModManifest(valid).ok).toBe(true);
	});
});

describe("theme scheme (mod API 2)", () => {
	const theme = (api: number, slot: Record<string, unknown>) =>
		parseModManifest({
			...valid,
			api,
			capabilities: [],
			slots: [
				{ type: "theme", id: "look", title: "Look", entry: "t.css", ...slot },
			],
		});

	it("speaks API 2 and still loads API 1 mods", () => {
		expect(MOD_API_VERSION).toBe(2);
		expect(modApiCompatible(1)).toBe(true);
	});

	it("a theme may say it is light or dark", () => {
		const parsed = theme(2, { scheme: "light" });
		expect(
			parsed.ok && parsed.manifest.kind === "mod" && parsed.manifest.slots[0],
		).toMatchObject({
			type: "theme",
			scheme: "light",
		});
		const plain = theme(2, {});
		expect(
			plain.ok && plain.manifest.kind === "mod" && plain.manifest.slots[0],
		).not.toHaveProperty("scheme");
	});

	it("refuses an unknown scheme, and a scheme in an API 1 mod", () => {
		const wrong = theme(2, { scheme: "sepia" });
		expect(wrong.ok).toBe(false);
		if (!wrong.ok)
			expect(wrong.problems.join()).toMatch(/scheme must be "light" or "dark"/);
		const old = theme(1, { scheme: "light" });
		expect(old.ok).toBe(false);
		if (!old.ok) expect(old.problems.join()).toMatch(/"api": 2/);
	});
});
