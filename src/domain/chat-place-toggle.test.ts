import { describe, expect, it } from "vitest";
import {
	chatPlaceToggleView,
	chatRunsHere,
	computerChatPlacement,
	hereDeviceOf,
	localOnlySendPlace,
	realChatFolder,
} from "./chat-place-toggle";
import type { ListedComputer } from "./local-capabilities";

describe("the real folder of a chat on a computer", () => {
	const opaque = "folder:cf1bc40f9ed3de04aaa5dbc4";
	it("keeps the folder this computer resolved from the server's opaque id", () => {
		expect(realChatFolder("/code/app", "/code/other")).toBe("/code/app");
	});
	it("falls back to the folder the app's own store recorded when the id no longer resolves (not picked any more, or picked under another spelling)", () => {
		expect(realChatFolder(opaque, "/code/app")).toBe("/code/app");
	});
	it("leaves an unresolvable id as it is when the store knows nothing", () => {
		expect(realChatFolder(opaque, undefined)).toBe(opaque);
	});
});

const folder = (path: string, repo?: string) => ({
	name: path.split("/").at(-1) ?? path,
	path,
	...(repo ? { repo } : {}),
});
const computer = (
	id: string,
	over: { online?: boolean; folders?: ReturnType<typeof folder>[] } = {},
): ListedComputer => ({
	id,
	name: `Mac ${id}`,
	online: over.online ?? true,
	capabilities: {
		providers: ["openai"],
		folders: over.folders ?? [folder("/p/demo-app", "acme/demo-app")],
	},
});
const base = {
	serverEnabled: true,
	place: "cloud" as "cloud" | "device" | null,
	busy: false,
	repository: "acme/demo-app" as string | null,
	devices: [computer("a")],
	hereDeviceId: "a" as string | null,
	chatDeviceId: null as string | null,
	canPushFromHere: true,
};

describe("chatPlaceToggleView", () => {
	it("shows nothing when local chats are off, the place is unknown, or there is no computer", () => {
		expect(chatPlaceToggleView({ ...base, serverEnabled: false })).toEqual({
			show: false,
		});
		expect(chatPlaceToggleView({ ...base, place: null })).toEqual({
			show: false,
		});
		expect(chatPlaceToggleView({ ...base, devices: [] })).toEqual({
			show: false,
		});
	});

	it("a cloud chat can move to a computer whose folder matches the repository", () => {
		const view = chatPlaceToggleView(base);
		if (!view.show) throw new Error("expected shown");
		expect(view.active).toBe("cloud");
		expect(view.device.disabled).toBeUndefined();
		expect(view.device.targets).toEqual([
			expect.objectContaining({
				deviceId: "a",
				folder: "/p/demo-app",
				here: true,
			}),
		]);
		expect(view.cloud.disabled).toBeUndefined();
	});

	it("matches the repository without regard to case and lists every matching folder", () => {
		const view = chatPlaceToggleView({
			...base,
			repository: "Acme/Demo-App",
			devices: [
				computer("a", {
					folders: [
						folder("/p/one", "acme/demo-app"),
						folder("/p/two", "acme/demo-app"),
						folder("/p/other", "acme/else"),
					],
				}),
				computer("b"),
			],
		});
		if (!view.show) throw new Error("expected shown");
		expect(view.device.targets.map((t) => t.folder)).toEqual([
			"/p/one",
			"/p/two",
			"/p/demo-app",
		]);
	});

	it("says to add the project folder when no online computer has it", () => {
		const view = chatPlaceToggleView({
			...base,
			devices: [computer("a", { folders: [folder("/p/x", "acme/else")] })],
		});
		if (!view.show) throw new Error("expected shown");
		expect(view.device.disabled).toBe(
			"Add this project's folder on this computer.",
		);
		expect(view.device.targets).toEqual([]);
	});

	it("does not ask for a folder that is there when chats cannot move back yet", () => {
		// A person whose chats stay on their computer: the server is told no folder.
		for (const [online, busy] of [
			[true, false],
			[false, false],
			[true, true],
		] as const) {
			const view = chatPlaceToggleView({
				...base,
				localOnly: true,
				busy,
				devices: [computer("a", { online, folders: [] })],
			});
			if (!view.show) throw new Error("expected shown");
			expect(view.device.disabled).toBe(
				"This chat cannot move back to a computer yet.",
			);
		}
	});

	it("a person whose chats stay on their computer moves one back to the app's own folders", () => {
		const back = {
			...base,
			localOnly: true,
			hereDeviceId: "a",
			// The server knows the computer (it may not have heard from it yet) and no folder.
			devices: [computer("a", { online: false, folders: [] })],
		};
		const mine = {
			path: "/p/demo-app",
			name: "demo-app",
			repo: "ACME/Demo-App",
		};
		const view = chatPlaceToggleView({
			...back,
			hereFolders: [mine, { path: "/p/other", name: "other" }],
		});
		if (!view.show) throw new Error("expected shown");
		expect(view.device).toEqual({
			targets: [
				{
					deviceId: "a",
					deviceName: "Mac a",
					folder: "/p/demo-app",
					folderName: "demo-app",
					here: true,
				},
			],
			hint: "Move this chat to this computer. A copy stays in the cloud.",
		});
		// Not read yet: neither "cannot" nor "add the folder" is known to be true.
		const reading = chatPlaceToggleView({ ...back, hereFolders: null });
		if (!reading.show) throw new Error("expected shown");
		expect(reading.device.disabled).toBe("Looking for this project's folder.");
		const none = chatPlaceToggleView({ ...back, hereFolders: [] });
		if (!none.show) throw new Error("expected shown");
		expect(none.device.disabled).toBe(
			"Add this project's folder on this computer.",
		);
		const busy = chatPlaceToggleView({
			...back,
			busy: true,
			hereFolders: [mine],
		});
		if (!busy.show) throw new Error("expected shown");
		expect(busy.device.disabled).toMatch(/turn is running/);
	});

	it("says no computer is online when every paired one is offline", () => {
		const view = chatPlaceToggleView({
			...base,
			devices: [computer("a", { online: false })],
		});
		if (!view.show) throw new Error("expected shown");
		expect(view.device.disabled).toBe("No computer is online.");
	});

	it("disables both options while a turn runs", () => {
		const view = chatPlaceToggleView({ ...base, busy: true });
		if (!view.show) throw new Error("expected shown");
		expect(view.device.disabled).toMatch(/turn is running/);
		const local = chatPlaceToggleView({
			...base,
			busy: true,
			place: "device",
			chatDeviceId: "a",
		});
		if (!local.show) throw new Error("expected shown");
		expect(local.cloud.disabled).toMatch(/turn is running/);
	});

	it("a cloud chat of a project without a GitHub repository cannot move to a computer", () => {
		const cloud = chatPlaceToggleView({ ...base, repository: null });
		if (!cloud.show) throw new Error("expected shown");
		expect(cloud.device.disabled).toMatch(/no GitHub repository/);
	});

	it("a chat on this computer with no repository can still ask to move to the cloud, with a hint instead of a refusal", () => {
		const local = chatPlaceToggleView({
			...base,
			place: "device",
			chatDeviceId: "a",
			repository: null,
		});
		if (!local.show) throw new Error("expected shown");
		expect(local.cloud.disabled).toBeUndefined();
		expect(local.cloud.hint).toMatch(/new private repository/i);
		expect(local.cloud.hint).toMatch(/nothing is sent until you say yes/i);
		// With a repository there is nothing to hint.
		const withRepo = chatPlaceToggleView({
			...base,
			place: "device",
			chatDeviceId: "a",
			repository: "acme/demo-app",
		});
		if (!withRepo.show) throw new Error("expected shown");
		expect(withRepo.cloud.hint).toBeUndefined();
	});

	it("a running turn, or another computer, still disables the move for a chat with no repository", () => {
		const busy = chatPlaceToggleView({
			...base,
			place: "device",
			chatDeviceId: "a",
			repository: null,
			busy: true,
		});
		if (!busy.show) throw new Error("expected shown");
		expect(busy.cloud.disabled).toMatch(/turn is running/i);
		const elsewhere = chatPlaceToggleView({
			...base,
			place: "device",
			chatDeviceId: "b",
			repository: null,
		});
		if (!elsewhere.show) throw new Error("expected shown");
		expect(elsewhere.cloud.disabled).toMatch(/Open ytimesy on/);
	});

	it("a chat on this computer is active here and moves to the cloud", () => {
		const view = chatPlaceToggleView({
			...base,
			place: "device",
			chatDeviceId: "a",
		});
		if (!view.show) throw new Error("expected shown");
		expect(view.active).toBe("device");
		expect(view.cloud.disabled).toBeUndefined();
	});

	it("a chat on another computer cannot be pushed from this window", () => {
		const view = chatPlaceToggleView({
			...base,
			place: "device",
			chatDeviceId: "b",
			devices: [computer("a"), computer("b")],
		});
		if (!view.show) throw new Error("expected shown");
		expect(view.cloud.disabled).toBe(
			"Open ytimesy on Mac b to move this chat to the cloud.",
		);
	});

	it("a chat only this computer holds has this computer as its place: the server has no row for it, and the default must not be Cloud", () => {
		const imported = { folder: "/p/demo-app" };
		expect(chatRunsHere({ place: "cloud" }, imported, "dev-a")).toEqual({
			place: "device",
			deviceId: "dev-a",
			folder: "/p/demo-app",
			localOnly: true,
		});
		const placed = { place: "device" as const, deviceId: "x", folder: "/f" };
		expect(chatRunsHere(placed, imported, "dev-a")).toBe(placed);
		// Moved to the cloud: an answer kept from before the move ("this computer")
		// never stands against the list that marks the chat moved.
		const moved = { ...imported, movedToCloud: true };
		const kept = {
			place: "device" as const,
			deviceId: "dev-a",
			folder: "/p/demo-app",
		};
		expect(chatRunsHere({ ...kept, localOnly: true }, moved, "dev-a")).toEqual({
			place: "cloud",
		});
		expect(chatRunsHere(kept, moved, "dev-a")).toEqual({ place: "cloud" });
		// Moved on to another computer since: the server's answer stands.
		expect(chatRunsHere(placed, moved, "dev-a")).toBe(placed);
		// A chat the server also lists under a project is not local-only.
		expect(
			chatRunsHere(
				{ place: "cloud" },
				{ folder: "/p", projectId: "p1" },
				"dev-a",
			),
		).toEqual({ place: "cloud" });
		// Back from the cloud: the server knows the computer, only the app the folder.
		const back = {
			place: "device",
			deviceId: "dev-a",
			folder: null,
			localOnly: true,
		} as const;
		expect(chatRunsHere(back, imported, "dev-a")).toEqual({
			...back,
			folder: imported.folder,
		});
		expect(chatRunsHere(back, imported, "dev-b")).toBe(back);
		expect(chatRunsHere({ place: "cloud" }, undefined, "dev-a")).toEqual({
			place: "cloud",
		});
		// A chat a local-only turn ran stays on this computer even once its folder's project is
		// noted on it (the server still has no chat row): the place is this computer, not Cloud.
		expect(
			chatRunsHere(
				{ place: "cloud" },
				{ folder: "/p", projectId: "p1", localOnly: true },
				"dev-a",
			),
		).toEqual({
			place: "device",
			deviceId: "dev-a",
			folder: "/p",
			localOnly: true,
		});
		// This computer not (yet) paired: the chat still runs here, never Cloud.
		expect(chatRunsHere({ place: "cloud" }, imported, null)).toEqual({
			place: "device",
			deviceId: null,
			folder: "/p/demo-app",
			localOnly: true,
		});
	});

	it("this computer's id while it is not paired yet is its last one: the chat's place does not fall to Cloud", () => {
		expect(
			hereDeviceOf({ paired: true, deviceId: "dev-a", lastDeviceId: "old" }),
		).toBe("dev-a");
		expect(
			hereDeviceOf({ paired: false, deviceId: null, lastDeviceId: "dev-a" }),
		).toBe("dev-a");
		expect(hereDeviceOf({ paired: false, deviceId: null })).toBeNull();
		expect(hereDeviceOf(null)).toBeNull();
	});

	it("a chat that moved to the cloud is in the cloud: the server's row is the place, whatever this computer's snapshot says", () => {
		expect(
			chatRunsHere(
				{ place: "cloud" },
				{ folder: "/p", localOnly: true, movedToCloud: true },
				"dev-a",
			),
		).toEqual({ place: "cloud" });
		expect(
			chatRunsHere(
				{ place: "cloud" },
				{ folder: "/p", movedToCloud: true },
				"dev-a",
			),
		).toEqual({ place: "cloud" });
	});

	it("a browser has no git to push with", () => {
		const view = chatPlaceToggleView({
			...base,
			place: "device",
			chatDeviceId: "a",
			hereDeviceId: null,
			canPushFromHere: false,
		});
		if (!view.show) throw new Error("expected shown");
		expect(view.cloud.disabled).toBe(
			"Open ytimesy on Mac a to move this chat to the cloud.",
		);
	});

	it("a local-only chat's first message goes out placed on this computer in its folder; any other chat is sent as it is", () => {
		expect(
			localOnlySendPlace({
				place: "device",
				deviceId: "dev-a",
				folder: "/p/demo",
				localOnly: true,
			}),
		).toEqual({ deviceId: "dev-a", folder: "/p/demo" });
		expect(
			localOnlySendPlace({
				place: "device",
				deviceId: "dev-a",
				folder: "/p/demo",
			}),
		).toBeNull();
		expect(localOnlySendPlace({ place: "cloud" })).toBeNull();
		expect(
			localOnlySendPlace({
				place: "device",
				deviceId: null,
				folder: "/p",
				localOnly: true,
			}),
		).toBeNull();
	});
});

describe("a browser's chat that a computer's list named", () => {
	it("is on that computer, whatever the server's row (a placeholder) says", () => {
		expect(computerChatPlacement({ place: "cloud" }, "dev-a")).toEqual({
			place: "device",
			deviceId: "dev-a",
			folder: null,
			localOnly: true,
		});
		expect(
			computerChatPlacement(
				{ place: "device", deviceId: "dev-b", folder: "f" },
				"dev-a",
			),
		).toMatchObject({ place: "device", deviceId: "dev-a" });
	});

	it("leaves the server's answer alone for any other chat", () => {
		const server = { place: "cloud" } as const;
		expect(computerChatPlacement(server, null)).toBe(server);
	});
});
