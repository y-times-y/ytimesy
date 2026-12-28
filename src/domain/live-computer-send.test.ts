import { describe, expect, it } from "vitest";
import {
	computerAttachmentRefusal,
	folderProjectNeedsComputer,
	folderProjectSendRefusal,
	folderSendCause,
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
		expect(folderProjectSendRefusal("FolderSendRemoteOffError")).toBe(
			"New chats from other devices are off on this computer. Turn them on in the app's Settings.",
		);
	});
	it("says the computer is off when it is", () => {
		expect(folderProjectSendRefusal("FolderSendOfflineError")).toBe(
			"This project's computer is off. Turn it on to start a chat there.",
		);
	});
	it("names which of the three other causes it was", () => {
		const cause = (computer: boolean, models: number) =>
			folderSendCause({ note: undefined, computer, models });
		expect(cause(false, 0)).toBe("FolderSendNoComputerError");
		expect(cause(true, 0)).toBe("FolderSendNoModelsError");
		expect(cause(true, 3)).toBe("FolderSendCloudModelError");
		expect(
			folderSendCause({ note: "offline", computer: false, models: 0 }),
		).toBe("FolderSendOfflineError");
	});
	it("says what to do for each, and never to choose a computer that is not there", () => {
		expect(folderProjectSendRefusal("FolderSendNoComputerError")).toBe(
			"This project's computer isn't ready yet. Try again, or restart ytimesy.",
		);
		expect(folderProjectSendRefusal("FolderSendNoModelsError")).toBe(
			"No local model is ready on this computer. Add one in Settings.",
		);
		expect(folderProjectSendRefusal("FolderSendCloudModelError")).toBe(
			"This project is a folder on this computer. Pick a model that runs here.",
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
