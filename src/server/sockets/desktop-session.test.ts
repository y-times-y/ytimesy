import { expect, it, vi } from "vitest";

vi.mock("../auth/auth", () => ({ requireUser: vi.fn() }));
vi.mock("../adapters/projects", () => ({ projectForOwner: vi.fn() }));
vi.mock("../adapters/freestyle/live", () => ({
	FreestyleWorkspaceMachinesLive: {},
}));
vi.mock("../services/capabilities", () => ({ WorkspaceMachineService: {} }));
vi.mock("../services/workspace-desktop", () => ({
	resolveDesktopRemote: vi.fn(),
}));

import type { ClientSocket } from "./client-socket";
import { connectRemote, desktopFailureMessage } from "./desktop-session";

const socket = { open: true } as ClientSocket;

it("connects to the edge route of a Freestyle viewer with the server-held credential", async () => {
	const openRemote = vi.fn(async () => socket);
	await expect(
		connectRemote(
			{ origin: "https://desk.test", authorization: "Basic x" },
			openRemote,
		),
	).resolves.toBe(socket);
	expect(openRemote).toHaveBeenCalledWith("wss://desk.test", {
		authorization: "Basic x",
	});
});

it("opens a viewer that brings its own opener (an EC2 workspace's, through its host) without the edge route", async () => {
	const openRemote = vi.fn(async () => socket);
	const open = vi
		.fn<(path: string) => Promise<ClientSocket>>()
		.mockRejectedValueOnce(new Error("not at /"))
		.mockResolvedValueOnce(socket);
	await expect(
		connectRemote(
			{ origin: "https://desk.test", authorization: "Basic x", open },
			openRemote,
		),
	).resolves.toBe(socket);
	expect(open.mock.calls).toEqual([[""], ["/websockify"]]);
	expect(openRemote).not.toHaveBeenCalled();
});

it("tells the viewer the desktop is still starting instead of the runtime's abort text", () => {
	for (const cause of [
		new DOMException("The operation was aborted", "AbortError"),
		new DOMException(
			"The operation was aborted due to timeout",
			"TimeoutError",
		),
		new Error("The operation was aborted"),
	])
		expect(desktopFailureMessage(cause)).toBe(
			"The desktop is still starting. Reconnect in a moment.",
		);
});

it("keeps other reasons and the sign-in message", () => {
	expect(
		desktopFailureMessage(new Response(null, { status: 401, statusText: "x" })),
	).toBe("Sign in required.");
	expect(desktopFailureMessage(new Error("Desktop is not ready."))).toBe(
		"Desktop is not ready.",
	);
});
