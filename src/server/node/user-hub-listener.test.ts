import { EventEmitter } from "node:events";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { startUserHubListener } from "./user-hub-listener";

class FakeClient extends EventEmitter {
	queries: string[] = [];
	connected = false;
	ended = false;
	failConnect = false;
	async connect() {
		if (this.failConnect) throw new Error("no connection");
		this.connected = true;
	}
	async query(sql: string) {
		this.queries.push(sql);
		return {};
	}
	async end() {
		this.ended = true;
	}
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it("listens on the hub channel and wakes the user named in each notification, ignoring other channels", async () => {
	const client = new FakeClient();
	const woken: string[] = [];
	const listener = startUserHubListener({
		connect: () => client,
		onWake: (userId) => woken.push(userId),
	});
	await vi.advanceTimersByTimeAsync(0);
	expect(client.queries).toEqual(['LISTEN "ytimesy_user_hub"']);
	client.emit("notification", {
		channel: "ytimesy_user_hub",
		payload: "user-1",
	});
	client.emit("notification", { channel: "something_else", payload: "user-2" });
	client.emit("notification", { channel: "ytimesy_user_hub", payload: "" });
	expect(woken).toEqual(["user-1"]);
	await listener.stop();
	expect(client.ended).toBe(true);
});

it("reconnects after the connection drops or cannot be made, with growing pauses, and keeps waking", async () => {
	const clients: FakeClient[] = [];
	const woken: string[] = [];
	const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
	const listener = startUserHubListener({
		connect: () => {
			const client = new FakeClient();
			// The first attempt cannot connect.
			client.failConnect = clients.length === 0;
			clients.push(client);
			return client;
		},
		onWake: (userId) => woken.push(userId),
		retryMs: [100, 200],
	});
	await vi.advanceTimersByTimeAsync(0);
	expect(clients).toHaveLength(1);
	await vi.advanceTimersByTimeAsync(100);
	expect(clients).toHaveLength(2);
	clients[1]?.emit("notification", {
		channel: "ytimesy_user_hub",
		payload: "u",
	});
	expect(woken).toEqual(["u"]);
	// The live connection drops: the next one comes after the first pause again.
	clients[1]?.emit("error", new Error("terminated"));
	await vi.advanceTimersByTimeAsync(100);
	expect(clients).toHaveLength(3);
	clients[2]?.emit("notification", {
		channel: "ytimesy_user_hub",
		payload: "v",
	});
	expect(woken).toEqual(["u", "v"]);
	await listener.stop();
	await vi.advanceTimersByTimeAsync(10_000);
	expect(clients).toHaveLength(3);
	warn.mockRestore();
});
