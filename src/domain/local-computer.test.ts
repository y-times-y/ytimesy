import { describe, expect, it } from "vitest";
import {
	COMPUTER_LIMITS,
	COMPUTER_TOOL_NAMES,
	COMPUTER_TOOLS,
	COMPUTER_USE_BLURB,
	COMPUTER_USE_FOOTNOTE,
	computerBannerView,
	computerUseInstructions,
	computerUseView,
	permissionLine,
} from "./local-computer";

describe("permissionLine", () => {
	it("says nothing when both are allowed or not known yet", () => {
		expect(permissionLine(null)).toBeNull();
		expect(
			permissionLine({ accessibility: true, screenRecording: true }),
		).toBeNull();
	});
	it("names what to enable for the helper, in one plain line", () => {
		expect(
			permissionLine({ accessibility: false, screenRecording: true }),
		).toBe(
			"Allow Accessibility for ytimesy Computer Tools in System Settings, then try again.",
		);
		expect(
			permissionLine({ accessibility: false, screenRecording: false }),
		).toBe(
			"Allow Accessibility and Screen Recording for ytimesy Computer Tools in System Settings, then try again.",
		);
	});
});

describe("computerUseView", () => {
	const base = {
		available: true,
		enabled: false,
		permissions: null,
		problem: null,
	};
	it("shows nothing where the helper is not part of the build", () => {
		expect(computerUseView(null)).toBeNull();
		expect(computerUseView({ ...base, available: false })).toBeNull();
	});
	it("is off by default, and says what that means", () => {
		const view = computerUseView(base);
		expect(view).toMatchObject({
			enabled: false,
			switchMeta: "Off. The agent cannot see or use your other apps.",
			permissions: [],
			line: null,
		});
	});
	it("lists the two permissions once on, with the helper's own answer", () => {
		const view = computerUseView({
			...base,
			enabled: true,
			permissions: { accessibility: true, screenRecording: false },
		});
		expect(view?.permissions).toEqual([
			{ key: "accessibility", label: "Accessibility", allowed: true },
			{ key: "screen", label: "Screen Recording", allowed: false },
		]);
		expect(view?.line).toContain("Screen Recording");
		expect(view?.switchMeta).toBe("On. You approve each app the first time.");
	});
	it("shows a problem in place of the permission line, and unknown permissions as not known", () => {
		const view = computerUseView({
			...base,
			enabled: true,
			problem: "The computer helper did not start.",
		});
		expect(view?.line).toBe("The computer helper did not start.");
		expect(view?.permissions.map((row) => row.allowed)).toEqual([null, null]);
	});
});

describe("the copy", () => {
	it("is short plain sentences, with no emoji", () => {
		for (const text of [COMPUTER_USE_BLURB, COMPUTER_USE_FOOTNOTE])
			expect(text).not.toMatch(/\p{Extended_Pictographic}/u);
		expect(COMPUTER_USE_BLURB.length).toBeLessThan(140);
		expect(COMPUTER_USE_FOOTNOTE).toContain("never available");
	});
});

describe("the tool list", () => {
	it("maps each agent tool to one helper tool, none of the refused ones", () => {
		const helpers = Object.values(COMPUTER_TOOLS).map((tool) => tool.helper);
		expect(new Set(helpers).size).toBe(helpers.length);
		for (const refused of [
			"paste",
			"drag",
			"screenshot_screen",
			"inspect_window",
		])
			expect(helpers).not.toContain(refused);
		expect(COMPUTER_TOOL_NAMES).toHaveLength(10);
	});
	it("states the limits the main process enforces", () => {
		expect(COMPUTER_LIMITS.callTimeoutMs).toBe(30_000);
		expect(COMPUTER_LIMITS.actionsPerTurn).toBeLessThan(
			COMPUTER_LIMITS.callsPerTurn,
		);
	});
});

describe("computerUseInstructions", () => {
	it("uses the names the model sees, and keeps the safety lines", () => {
		const text = computerUseInstructions((name) => `mcp__ytimesy__${name}`);
		expect(text).toContain("mcp__ytimesy__computer_list_apps");
		expect(text).toContain("password field");
		expect(text).toContain("Stop");
		expect(text).toContain("built-in browser");
	});
});

describe("computerBannerView", () => {
	const idle = {
		agentActive: false,
		asking: false,
		userControl: false,
		app: null,
	};
	it("shows nothing for a turn that holds nothing", () => {
		expect(computerBannerView(null)).toBeNull();
		expect(computerBannerView(idle)).toBeNull();
	});
	it("names the app while a call is in flight, with Stop", () => {
		expect(
			computerBannerView({ ...idle, agentActive: true, app: "Notes" }),
		).toEqual({
			text: "The agent is using your computer (Notes).",
			action: "stop",
			label: "Stop",
		});
	});
	it("says it is asking while the person has not answered the dialog, with Stop", () => {
		expect(
			computerBannerView({
				...idle,
				agentActive: true,
				asking: true,
				app: "Notes",
			}),
		).toEqual({
			text: "The agent is asking to use Notes. Answer the dialog, or Stop.",
			action: "stop",
			label: "Stop",
		});
	});
	it("offers Hand back once the person has taken the computer", () => {
		expect(computerBannerView({ ...idle, userControl: true })).toMatchObject({
			action: "hand-back",
			label: "Hand back",
		});
	});
});
