import { describe, expect, it } from "vitest";
import { TURN_BOX_PATHS } from "../../domain/turn-box-protocol";
import { fakeEdge } from "./turn-box-fake-edge";
import { routeTurnBoxEdge } from "./turn-box-routes";

/** The box's own socket (register and claim as frames): its upgrade is the one request, checked like a claim. */
describe("the box socket's upgrade", () => {
	const upgrade = (token: string | null, upgradeHeader = "websocket") =>
		new Request(`https://edge.test${TURN_BOX_PATHS.link}`, {
			headers: {
				...(token ? { authorization: `Bearer ${token}` } : {}),
				upgrade: upgradeHeader,
			},
		});

	it("is served only when the Worker serves it", async () => {
		const edge = await fakeEdge();
		const response = await routeTurnBoxEdge(upgrade(edge.identity), edge.deps);
		expect(response.status).toBe(404);
	});

	it("hands a verified, active box to the socket", async () => {
		const edge = await fakeEdge();
		const seen: string[] = [];
		const deps = {
			...edge.deps,
			forwardLinkSocket: async (identity: { boxId: string }) => {
				seen.push(identity.boxId);
				return new Response(null, { status: 204 });
			},
		};
		expect((await routeTurnBoxEdge(upgrade(edge.identity), deps)).status).toBe(
			204,
		);
		expect(seen).toEqual(["box-a"]);
	});

	it("refuses a missing or forged identity, a plain request and a revoked box", async () => {
		const edge = await fakeEdge();
		const deps = {
			...edge.deps,
			forwardLinkSocket: async () => new Response(null, { status: 204 }),
		};
		expect((await routeTurnBoxEdge(upgrade(null), deps)).status).toBe(401);
		expect((await routeTurnBoxEdge(upgrade("ytbi1.a.b"), deps)).status).toBe(
			401,
		);
		expect(
			(await routeTurnBoxEdge(upgrade(edge.identity, "none"), deps)).status,
		).toBe(426);
		edge.state.revoked = true;
		expect((await routeTurnBoxEdge(upgrade(edge.identity), deps)).status).toBe(
			403,
		);
	});
});
