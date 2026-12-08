import { describe, expect, it } from "vitest";
import { signDeliveryRequest } from "../../../domain/delivery-auth";
import {
	argsDigest,
	COMPUTER_LIST_CHAT,
	DEVICE_HUB_PATHS,
} from "../../../domain/device-hub-protocol";
import {
	generateTurnBoxKeyPair,
	issueReadRequest,
} from "../../../domain/turn-box-grant";
import { routeDeviceHub } from "./device-hub-routes";

/**
 * The hub's route for the web Worker's signed reads, with a stand-in for the
 * Durable Object: which user may ask for the computer ops (list, send, stop,
 * place), and how big a send may be.
 */
const DEVICE = "11111111-1111-4111-8111-111111111111";
const SECRET = "delivery-secret-for-the-test-0123456789abcdef";
const URL_READ = `https://hub.test${DEVICE_HUB_PATHS.read}`;

async function setup(options: { localOnly?: (user: string) => boolean } = {}) {
	const keys = await generateTurnBoxKeyPair();
	const relayed: unknown[] = [];
	const deps = {
		hub: () => ({
			fetch: async (request: Request) => {
				relayed.push(await request.json());
				return new Response("ok");
			},
		}),
		publicKey: keys.publicKey,
		deliverySecret: SECRET,
		deviceUsers: new Set(["*"]),
		localFirst: () => true,
		...(options.localOnly ? { localOnly: options.localOnly } : {}),
		ops: {
			deviceActive: async () => true,
			inboxList: async () => [],
			inboxAck: async () => 0,
		},
	};
	async function ask(input: {
		user?: string;
		op: string;
		args?: Record<string, unknown>;
	}) {
		const args = input.args ?? {};
		const envelope = await issueReadRequest(keys.privateKey, {
			userId: input.user ?? "user-1",
			chatId: COMPUTER_LIST_CHAT,
			deviceId: DEVICE,
			op: input.op,
			argsDigest: await argsDigest(args),
			viewerId: "viewer-12345678",
			viewerLabel: "Chrome on Mac",
		});
		const body = JSON.stringify({ envelope, args });
		return routeDeviceHub(
			new Request(URL_READ, {
				method: "POST",
				headers: {
					...(await signDeliveryRequest(SECRET, "POST", URL_READ, body)),
					"content-type": "application/json",
				},
				body,
			}),
			deps as never,
		);
	}
	return { ask, relayed };
}

describe("the hub's computer ops", () => {
	it("relays a chat read for a local-first user whether or not they are on local-only", async () => {
		const { ask, relayed } = await setup();
		expect((await ask({ op: "page" })).status).toBe(200);
		expect(relayed).toHaveLength(1);
	});

	it("refuses list, send, stop and place for a user not on the local-only rollout, and relays nothing", async () => {
		const { ask, relayed } = await setup({ localOnly: () => false });
		for (const op of ["list", "send", "stop", "place"]) {
			const answer = await ask({ op });
			expect(answer.status).toBe(403);
			expect(await answer.json()).toEqual({ error: "forbidden" });
		}
		expect(relayed).toHaveLength(0);
	});

	it("fails closed when the route was given no local-only rule", async () => {
		const { ask, relayed } = await setup();
		expect((await ask({ op: "list" })).status).toBe(403);
		expect(relayed).toHaveLength(0);
	});

	it("relays the computer ops for a user on the local-only rollout, and only that user", async () => {
		const { ask, relayed } = await setup({
			localOnly: (user) => user === "user-1",
		});
		expect((await ask({ op: "list", args: { limit: 20 } })).status).toBe(200);
		expect((await ask({ op: "list", user: "user-2" })).status).toBe(403);
		expect(relayed).toHaveLength(1);
	});

	it("takes a sealed send of the largest size and refuses a body beyond it", async () => {
		const { ask } = await setup({ localOnly: () => true });
		const big = await ask({
			op: "send",
			args: { messageId: "message-0001", sealed: "A".repeat(290_000) },
		});
		expect(big.status).toBe(200);
		const huge = await ask({
			op: "send",
			args: { messageId: "message-0002", sealed: "A".repeat(400_000) },
		});
		expect(huge.status).toBe(413);
	});
});
