import { describe, expect, it } from "vitest";
import {
	capabilitiesFromState,
	computerChoices,
	localPlaceAllowed,
	parseDeviceCapabilities,
} from "./local-capabilities";
import { localRouteId } from "./local-route";

const caps = {
	providers: ["openai", "codex"],
	planModels: { codex: [{ id: "gpt-6.2-sol", label: "GPT X" }] },
	folders: [{ name: "app", path: "/Users/a/app" }],
} as const;
const writable = JSON.parse(JSON.stringify(caps));

describe("capabilities a computer reports", () => {
	it("carries provider ids, plan model ids and folders, never a key", () => {
		const reported = capabilitiesFromState({
			providers: ["openai"],
			folders: ["/Users/a/app", "C:\\work\\site"],
			planModels: {},
			// Anything else on the state is left out.
			...({ keys: { openai: "sk-secret" }, deviceId: "d" } as object),
		});
		expect(reported).toEqual({
			providers: ["openai"],
			folders: [
				{ name: "app", path: "/Users/a/app" },
				{ name: "site", path: "C:\\work\\site" },
			],
		});
		expect(JSON.stringify(reported)).not.toContain("sk-secret");
	});

	it("keeps a plan's catalog only for a provider the computer has", () => {
		const reported = capabilitiesFromState({
			providers: ["codex"],
			folders: [],
			planModels: {
				codex: [{ id: "m", label: "M" }],
				openai: [{ id: "z", label: "Z" }],
			},
		});
		expect(reported.planModels).toEqual({ codex: [{ id: "m", label: "M" }] });
	});

	it("refuses unknown providers, extra fields and oversized lists", () => {
		expect(parseDeviceCapabilities({ providers: ["nope"], folders: [] })).toBe(
			null,
		);
		expect(
			parseDeviceCapabilities({ providers: [], folders: [], key: "sk-x" }),
		).toBe(null);
		expect(
			parseDeviceCapabilities({
				providers: [],
				folders: Array.from({ length: 101 }, (_, i) => ({
					name: "f",
					path: `/f${i}`,
				})),
			}),
		).toBe(null);
		expect(parseDeviceCapabilities(null)).toBe(null);
		expect(parseDeviceCapabilities(writable)).toEqual(writable);
	});
});

describe("a place a computer may be sent to", () => {
	const place = { folder: "/Users/a/app" };
	it("accepts a reported folder with a model of a reported provider", () => {
		expect(
			localPlaceAllowed(writable, place, localRouteId("codex", "gpt-6.2-sol")),
		).toEqual({ ok: true });
	});
	it("refuses a folder the computer did not report", () => {
		expect(
			localPlaceAllowed(
				writable,
				{ folder: "/etc" },
				localRouteId("codex", "gpt-6.2-sol"),
			),
		).toMatchObject({ ok: false });
	});
	it("refuses a provider the computer has no login for", () => {
		expect(
			localPlaceAllowed(writable, place, localRouteId("anthropic", "claude-x")),
		).toMatchObject({ ok: false });
	});
	it("refuses a plan model outside the plan's reported catalog", () => {
		expect(
			localPlaceAllowed(writable, place, localRouteId("codex", "other")),
		).toMatchObject({ ok: false });
	});
	it("refuses a model that is not a local route", () => {
		expect(localPlaceAllowed(writable, place, "api/c/m")).toMatchObject({
			ok: false,
		});
	});
	it("trusts an older app that reported nothing", () => {
		expect(
			localPlaceAllowed(null, place, localRouteId("openai", "x")),
		).toEqual({ ok: true });
	});
});

describe("computer choices for the composer", () => {
	const devices = [
		{ id: "1", name: "Studio", online: true, capabilities: writable },
		{ id: "2", name: "Old", online: false, capabilities: writable },
		{ id: "3", name: "Bare", online: true, capabilities: null },
	];
	it("lists this computer first, then others, offline last and disabled", () => {
		const choices = computerChoices(devices, "1");
		expect(choices.map((c) => [c.id, c.disabled, c.here])).toEqual([
			["1", false, true],
			["3", true, false],
			["2", true, false],
		]);
		expect(choices[2]?.note).toBe("offline");
		expect(choices[1]?.note).toBe("not set up");
	});
	it("gives a choosable computer its folders and models", () => {
		const first = computerChoices(devices, null)[0];
		expect(first?.folders).toEqual(writable.folders);
		expect(first?.models.map((m) => m.id)).toContain(
			localRouteId("codex", "gpt-6.2-sol"),
		);
	});
});
