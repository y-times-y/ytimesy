import { describe, expect, it } from "vitest";
import { localConnection } from "./local-connection";
import {
	sidebarChatStatus,
	sidebarChatStatusLabel,
} from "./sidebar-chat-status";
import { sidebarStatusGroup } from "./sidebar-chats";

const up = { paired: true, runner: "running" as const };

describe("the connection state of a chat on this computer", () => {
	it("is nothing in a browser, before the app answers, and for a chat elsewhere", () => {
		expect(localConnection(null, true)).toBeNull();
		expect(
			localConnection({ paired: true, runner: "off", restarting: true }, false),
		).toBeNull();
	});
	it("is nothing while the runner is up: the store's state is believed", () => {
		expect(localConnection(up, true)).toBeNull();
	});
	it("is Reconnecting while the runner restarts, Offline when it is off and not coming back", () => {
		expect(
			localConnection({ paired: true, runner: "off", restarting: true }, true),
		).toBe("reconnecting");
		expect(localConnection({ paired: true, runner: "off" }, true)).toBe(
			"offline",
		);
	});
	it("is nothing when this computer is not paired (no runner is expected) or was refused", () => {
		expect(localConnection({ paired: false, runner: "off" }, true)).toBeNull();
		expect(
			localConnection({ paired: true, runner: "refused" }, true),
		).toBeNull();
	});
});

describe("the row status order: needs you, connection, then Working", () => {
	const running = { running: true };
	it("shows the connection state instead of Working, and never pulses it", () => {
		const status = sidebarChatStatus({
			...running,
			connection: "reconnecting",
		});
		expect(status).toEqual({ kind: "connection", state: "reconnecting" });
		expect(sidebarChatStatusLabel(status)).toBe("Reconnecting");
		expect(
			sidebarChatStatusLabel(
				sidebarChatStatus({ ...running, connection: "offline" }),
			),
		).toBe("Offline");
	});
	it("still shows what needs the person first", () => {
		expect(
			sidebarChatStatus({
				...running,
				waitingOn: "question",
				connection: "offline",
			}).kind,
		).toBe("asking");
	});
	it("is Working again as soon as the connection is up", () => {
		expect(sidebarChatStatus({ ...running, connection: null }).kind).toBe(
			"working",
		);
	});
	it("keeps a chat in its group, so a restart that completes moves nothing", () => {
		expect(sidebarStatusGroup({ running: true })).toBe("working");
	});
});
