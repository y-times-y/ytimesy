import { describe, expect, it } from "vitest";
import { chatPlaceToggleView } from "./chat-place-toggle";
import type { ListedComputer } from "./local-capabilities";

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

	it("a project without a GitHub repository cannot move either way", () => {
		const cloud = chatPlaceToggleView({ ...base, repository: null });
		if (!cloud.show) throw new Error("expected shown");
		expect(cloud.device.disabled).toMatch(/no GitHub repository/);
		const local = chatPlaceToggleView({
			...base,
			place: "device",
			chatDeviceId: "a",
			repository: null,
		});
		if (!local.show) throw new Error("expected shown");
		expect(local.cloud.disabled).toMatch(/no GitHub repository/);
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
});

describe("the Super agent's toggle (Y² pushes nothing)", () => {
	it("a Y² on a computer can come back to the cloud from any window", () => {
		// The launcher passes the chat's own computer as "here" and allows the move.
		const view = chatPlaceToggleView({
			...base,
			place: "device",
			chatDeviceId: "a",
			hereDeviceId: "a",
			canPushFromHere: true,
		});
		expect(view).toMatchObject({ show: true, active: "device", cloud: {} });
	});
	it("a cloud Y² lists the project's folders on online computers", () => {
		const view = chatPlaceToggleView({ ...base, place: "cloud" });
		expect(view).toMatchObject({
			show: true,
			active: "cloud",
			device: { targets: [{ deviceId: "a", folder: "/p/demo-app" }] },
		});
	});
});
