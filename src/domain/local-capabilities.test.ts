import { describe, expect, it } from "vitest";
import {
	capabilitiesFromState,
	choiceForChat,
	cloudChoiceBlock,
	composerComputers,
	computerChoices,
	isStalePairing,
	localPlaceAllowed,
	parseDeviceCapabilities,
	storedCapabilities,
	unlessStalePairing,
	withLiveFolders,
	whereItRunsView,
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
		expect(localPlaceAllowed(null, place, localRouteId("openai", "x"))).toEqual(
			{ ok: true },
		);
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
	it("disables a computer that does not accept remote starts, except for the app on it", () => {
		const closed = [
			{ ...devices[0], remoteStarts: false },
			{ ...devices[0], id: "4", name: "Open", remoteStarts: true },
		];
		// A browser (no computer of its own): the closed one cannot be picked.
		const fromBrowser = computerChoices(closed, null);
		expect(fromBrowser.find((c) => c.id === "1")).toMatchObject({
			disabled: true,
			note: "remote starts off",
		});
		expect(fromBrowser.find((c) => c.id === "4")?.disabled).toBe(false);
		// The desktop app on that computer: still its own.
		expect(
			computerChoices(closed, "1").find((c) => c.id === "1"),
		).toMatchObject({ disabled: false, here: true });
		// From another computer's app it is closed again.
		expect(
			computerChoices(closed, "4").find((c) => c.id === "1"),
		).toMatchObject({ disabled: true, note: "remote starts off" });
		// An older server that does not say is not a refusal.
		expect(computerChoices(devices, null)[0]?.disabled).toBe(false);
	});
	it("still lets an existing chat on a computer that is closed to remote starts take a follow-up", () => {
		const closed = [{ ...devices[0], remoteStarts: false }];
		const choices = computerChoices(closed, null);
		// Closed to new chats ...
		expect(choiceForChat(choices, "1", true)).toBeUndefined();
		// ... but a follow-up into a chat already there is allowed (the server allows it too).
		expect(choiceForChat(choices, "1", false)?.id).toBe("1");
		// Offline: a follow-up stays on the computer (the server says it is offline); a new chat cannot pick it.
		const offline = computerChoices([{ ...devices[0], online: false }], null);
		expect(choiceForChat(offline, "1", false)?.id).toBe("1");
		expect(choiceForChat(offline, "1", true)).toBeUndefined();
	});
	it("gives a choosable computer its folders and models", () => {
		const first = computerChoices(devices, null)[0];
		expect(first?.folders).toEqual(writable.folders);
		expect(first?.models.map((m) => m.id)).toContain(
			localRouteId("codex", "gpt-6.2-sol"),
		);
	});
});

describe("the composer's computers with this app's live state", () => {
	const server = [
		{ id: "1", name: "Studio", online: true, capabilities: writable },
		{ id: "2", name: "Laptop", online: true, capabilities: writable },
	];
	const here = (over: object = {}) => ({
		paired: true,
		deviceId: "2",
		runner: "running" as const,
		providers: ["openai" as const],
		folders: ["/Users/b/new"],
		...over,
	});
	it("reads this computer from the app, not from the last heartbeat", () => {
		const choices = composerComputers(server, here());
		expect(choices[0]).toMatchObject({ id: "2", here: true, disabled: false });
		expect(choices[0]?.folders).toEqual([
			{ name: "new", path: "/Users/b/new" },
		]);
	});
	it("offers this computer before it has a folder (the chip adds one)", () => {
		const choices = composerComputers(server, here({ folders: [] }));
		expect(choices[0]).toMatchObject({ id: "2", here: true, disabled: false });
	});
	it("adds this computer from the app when the server list has not caught up", () => {
		const choices = composerComputers([], here({ deviceId: "9" }));
		expect(choices.map((c) => [c.id, c.here, c.name])).toEqual([
			["9", true, "This computer"],
		]);
	});
	it("disables this computer with no key, and when its runner is refused", () => {
		expect(composerComputers(server, here({ providers: [] }))[0]).toMatchObject(
			{
				here: true,
				disabled: true,
				note: "not set up",
			},
		);
		expect(
			composerComputers(server, here({ runner: "refused" }))[0],
		).toMatchObject({ here: true, disabled: true, note: "offline" });
	});
	it("keeps a computer of the list that is not this one as reported", () => {
		const choices = composerComputers(server, here());
		expect(choices.find((c) => c.id === "1")).toMatchObject({
			here: false,
			disabled: false,
		});
	});
});

describe("whether the composer shows Where it runs", () => {
	const usable = computerChoices(
		[{ id: "1", name: "A", online: true, capabilities: writable }],
		null,
	);
	const app = (over: object = {}) => ({
		paired: true,
		deviceId: "1",
		runner: "running" as const,
		providers: [] as never[],
		folders: [],
		...over,
	});
	it("shows nothing while the server answer is unknown or says local chats are off", () => {
		expect(
			whereItRunsView({ serverEnabled: undefined, choices: usable, here: null })
				.show,
		).toBe(false);
		expect(
			whereItRunsView({ serverEnabled: false, choices: usable, here: app() })
				.show,
		).toBe(false);
	});
	it("shows nothing in a browser with no paired computer", () => {
		expect(
			whereItRunsView({ serverEnabled: true, choices: [], here: null }).show,
		).toBe(false);
	});
	it("shows cloud and the computers in a browser that has some", () => {
		expect(
			whereItRunsView({ serverEnabled: true, choices: usable, here: null }),
		).toEqual({ show: true });
	});
	it("tells the app to set this computer up, then to add a key", () => {
		expect(
			whereItRunsView({
				serverEnabled: true,
				choices: [],
				here: app({ paired: false, deviceId: null }),
			}),
		).toEqual({ show: true, hint: "This computer: set up" });
		const noKey = composerComputers([], app());
		expect(
			whereItRunsView({ serverEnabled: true, choices: noKey, here: app() }),
		).toEqual({ show: true, hint: "This computer: add a key or sign in" });
	});
	it("says nothing extra when this computer is ready", () => {
		const ready = app({ providers: ["openai"] });
		expect(
			whereItRunsView({
				serverEnabled: true,
				choices: composerComputers([], ready),
				here: ready,
			}),
		).toEqual({ show: true });
	});
});

describe("a pairing the server does not know", () => {
	const app = {
		paired: true,
		deviceId: "gone",
		runner: "running" as const,
		providers: ["openai" as const],
		folders: ["/work"],
	};
	const list = (ids: string[]) => ({
		enabled: true,
		devices: ids.map((id) => ({ id })),
	});
	it("is stale only when the list is available and lacks the device", () => {
		expect(isStalePairing(app, list(["other"]))).toBe(true);
		expect(isStalePairing(app, list([]))).toBe(true);
		expect(isStalePairing(app, list(["gone"]))).toBe(false);
		expect(isStalePairing(app, undefined)).toBe(false);
		expect(isStalePairing(app, { enabled: false, devices: [] })).toBe(false);
		expect(
			isStalePairing({ ...app, paired: false, deviceId: null }, list([])),
		).toBe(false);
		expect(isStalePairing(null, list([]))).toBe(false);
	});
	it("shows the set-up hint instead of hiding the chip", () => {
		const here = unlessStalePairing(app, list(["other"]));
		expect(here?.paired).toBe(false);
		expect(
			whereItRunsView({
				serverEnabled: true,
				choices: composerComputers([], here),
				here,
			}),
		).toEqual({ show: true, hint: "This computer: set up" });
	});
	it("keeps a known pairing as it is", () => {
		expect(unlessStalePairing(app, list(["gone"]))).toBe(app);
	});
});

describe("choosing Cloud when cloud cannot run", () => {
	it("says why instead of staying on this computer silently", () => {
		expect(cloudChoiceBlock("")).toMatch(/cloud model/i);
		expect(cloudChoiceBlock("some-model")).toBeNull();
	});
});

describe("a local-only computer reports no folder, path or repository", () => {
	it("keeps providers and models and sends an empty folder list", () => {
		const state = {
			providers: ["codex"] as const,
			folders: ["/Users/a/secret-app", "C:\\work\\site"],
			repos: { "/Users/a/secret-app": "owner/private-repo" },
			planModels: { codex: [{ id: "m", label: "M" }] },
		};
		const normal = capabilitiesFromState(state);
		expect(normal.folders).toHaveLength(2);
		const only = capabilitiesFromState({ ...state, omitFolders: true });
		expect(only.folders).toEqual([]);
		expect(only.providers).toEqual(["codex"]);
		expect(only.planModels).toEqual({ codex: [{ id: "m", label: "M" }] });
		// Nothing of the folders is anywhere in what is sent.
		expect(JSON.stringify(only)).not.toMatch(/secret-app|private-repo|site/);
		expect(parseDeviceCapabilities(JSON.parse(JSON.stringify(only)))).toEqual(
			only,
		);
	});
});

describe("a plan model's fast flag", () => {
	it("is reported when set and left out when not, and parses either way", () => {
		const reported = capabilitiesFromState({
			providers: ["codex"],
			folders: [],
			planModels: {
				codex: [
					{ id: "a", label: "A", fast: true },
					{ id: "b", label: "B" },
				],
			},
		});
		expect(reported.planModels).toEqual({
			codex: [
				{ id: "a", label: "A", fast: true },
				{ id: "b", label: "B" },
			],
		});
		expect(
			parseDeviceCapabilities(JSON.parse(JSON.stringify(reported))),
		).toEqual(reported);
		// An older app reports no flag.
		expect(
			parseDeviceCapabilities({
				providers: ["codex"],
				folders: [],
				planModels: { codex: [{ id: "b", label: "B" }] },
			})?.planModels,
		).toEqual({ codex: [{ id: "b", label: "B" }] });
	});
});

describe("what the server stores of a computer's report", () => {
	const reported = {
		providers: ["claude-code" as const],
		folders: [{ name: "shop-app", path: "/Users/ada/shop-app" }],
	};
	it("keeps no folders key at all for a local-only user (not even an empty one)", () => {
		const stored = storedCapabilities(reported, true);
		expect(stored).toEqual({ providers: ["claude-code"] });
		expect("folders" in stored).toBe(false);
	});
	it("keeps the report as it was for everyone else", () => {
		expect(storedCapabilities(reported, false)).toEqual(reported);
	});
	it("reads a stored report without the key as a computer with no folders", () => {
		expect(parseDeviceCapabilities({ providers: ["claude-code"] })).toEqual({
			providers: ["claude-code"],
			folders: [],
		});
	});
});

describe("the folders a browser's composer offers on a local-only computer", () => {
	const device = (folders: { name: string; path: string }[] = []) => ({
		id: "d1",
		name: "Het.local",
		online: true,
		capabilities: { providers: ["claude-code" as const], folders },
	});
	it("takes the computer's own list: an opaque id stands where the path would", () => {
		const [shown] = withLiveFolders(
			[device()],
			new Map([["d1", [{ id: "f-1", name: "shop-app" }]]]),
		);
		expect(shown?.capabilities?.folders).toEqual([
			{ name: "shop-app", path: "f-1" },
		]);
	});
	it("leaves a computer the list says nothing of exactly as it is", () => {
		const own = device([{ name: "app", path: "/Users/ada/app" }]);
		expect(withLiveFolders([own], new Map())).toEqual([own]);
	});
});
