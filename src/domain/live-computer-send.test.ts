import { describe, expect, it } from "vitest";
import {
	computerAttachmentRefusal,
	folderNeedsSignInHere,
	folderProjectNeedsComputer,
	folderProjectSendRefusal,
	TEXT_ONLY_LINE,
} from "./live-computer-send";

describe("files for a chat on a computer the browser lists live", () => {
	it("are refused with one plain line when attached, in a browser", () => {
		expect(
			computerAttachmentRefusal({ desktopApp: false, toLiveComputer: true }),
		).toBe(TEXT_ONLY_LINE);
		expect(TEXT_ONLY_LINE.split("\n")).toHaveLength(1);
	});
	it("are not refused in the desktop app, nor for a chat that does not go through the relay", () => {
		expect(
			computerAttachmentRefusal({ desktopApp: true, toLiveComputer: true }),
		).toBeNull();
		expect(
			computerAttachmentRefusal({ desktopApp: false, toLiveComputer: false }),
		).toBeNull();
	});
});

describe("a send in a project that lives on a computer the composer cannot start a chat on", () => {
	it("says new chats from other devices are off there, when that is why (not 'Choose this computer', which cannot be chosen)", () => {
		expect(folderProjectSendRefusal({ note: "remote starts off" })).toBe(
			"New chats from other devices are off on this computer. Turn them on in the app's Settings.",
		);
	});
	it("says the computer is off when it is", () => {
		expect(folderProjectSendRefusal({ note: "offline" })).toBe(
			"This project's computer is off. Turn it on to start a chat there.",
		);
	});
	it("asks to choose the computer otherwise", () => {
		expect(folderProjectSendRefusal(undefined)).toBe(
			"This project is a folder on this computer. Choose this computer to chat.",
		);
	});
});

describe("folderProjectNeedsComputer", () => {
	const folder = { folderProject: true, chatMoved: false, onComputer: false };
	it("keeps a folder project's chat on its computer", () => {
		expect(folderProjectNeedsComputer(folder)).toBe(true);
		expect(folderProjectNeedsComputer({ ...folder, onComputer: true })).toBe(
			false,
		);
	});
	it("lets a chat that moved to the cloud go there", () => {
		expect(folderProjectNeedsComputer({ ...folder, chatMoved: true })).toBe(
			false,
		);
	});
	it("asks nothing of a repository project", () => {
		expect(
			folderProjectNeedsComputer({ ...folder, folderProject: false }),
		).toBe(false);
	});
});

describe("folderNeedsSignInHere", () => {
	const here = { paired: true, deviceId: "mac", providers: [] };
	const ask = (over: object) =>
		folderNeedsSignInHere({
			needsComputer: true,
			here,
			projectDeviceId: "mac",
			...over,
		});
	it("asks for this computer's sign-in when no model works on it", () => {
		expect(ask({})).toBe(true);
		expect(ask({ projectDeviceId: null })).toBe(true);
	});
	it("does not when a model works here, the folder is elsewhere, or in a browser", () => {
		expect(ask({ here: { ...here, providers: ["codex"] } })).toBe(false);
		expect(ask({ projectDeviceId: "other" })).toBe(false);
		expect(ask({ here: null })).toBe(false);
		expect(ask({ needsComputer: false })).toBe(false);
	});
});
