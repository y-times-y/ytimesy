import { describe, expect, it } from "vitest";
import { TURN_BOX_PATHS } from "../../domain/turn-box-protocol";
import { FAKE_TURN, fakeEdge } from "./turn-box-fake-edge";

/** The app asks the server (by its device identity) whether its user is on the local-first rollout. */
async function ask(
	edge: Awaited<ReturnType<typeof fakeEdge>>,
	identity = edge.deviceIdentity,
	body: unknown = {},
) {
	return edge.fetchEdge(
		new Request(`https://edge.test${TURN_BOX_PATHS.deviceLocalFirst}`, {
			method: "POST",
			headers: {
				authorization: `Bearer ${identity}`,
				"content-type": "application/json",
			},
			body: JSON.stringify(body),
		}),
	);
}

describe("the edge's local-first answer for a computer", () => {
	it("says on for a user on the allowlist", async () => {
		const edge = await fakeEdge({ deviceUsers: FAKE_TURN.user_id });
		(edge.deps as { localFirst?: (id: string) => boolean }).localFirst = (
			user,
		) => user === FAKE_TURN.user_id;
		const response = await ask(edge);
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ localFirst: true });
	});

	it("says off for a user not on the allowlist, and for one without local devices", async () => {
		const edge = await fakeEdge({ deviceUsers: FAKE_TURN.user_id });
		(edge.deps as { localFirst?: (id: string) => boolean }).localFirst = () =>
			false;
		expect(await (await ask(edge)).json()).toEqual({ localFirst: false });
		const noDevices = await fakeEdge({ deviceUsers: "someone-else" });
		(noDevices.deps as { localFirst?: (id: string) => boolean }).localFirst =
			() => true;
		expect(await (await ask(noDevices)).json()).toEqual({ localFirst: false });
	});

	it("takes no claim from the body: only the identity decides", async () => {
		const edge = await fakeEdge({ deviceUsers: FAKE_TURN.user_id });
		(edge.deps as { localFirst?: (id: string) => boolean }).localFirst = () =>
			false;
		const response = await ask(edge, edge.deviceIdentity, {
			localFirst: true,
			userId: "anyone",
		});
		expect(await response.json()).toEqual({ localFirst: false });
	});

	it("adds localOnly only for a user on both rollouts, and never without local-first", async () => {
		type Deps = {
			localFirst?: (id: string) => boolean;
			localOnly?: (id: string) => boolean;
		};
		const both = await fakeEdge({ deviceUsers: FAKE_TURN.user_id });
		(both.deps as Deps).localFirst = () => true;
		(both.deps as Deps).localOnly = () => true;
		expect(await (await ask(both)).json()).toEqual({
			localFirst: true,
			localOnly: true,
		});
		const onlyOff = await fakeEdge({ deviceUsers: FAKE_TURN.user_id });
		(onlyOff.deps as Deps).localFirst = () => true;
		(onlyOff.deps as Deps).localOnly = () => false;
		expect(await (await ask(onlyOff)).json()).toEqual({ localFirst: true });
		const noFirst = await fakeEdge({ deviceUsers: FAKE_TURN.user_id });
		(noFirst.deps as Deps).localFirst = () => false;
		(noFirst.deps as Deps).localOnly = () => true;
		expect(await (await ask(noFirst)).json()).toEqual({ localFirst: false });
	});

	it("refuses a wrong identity and a revoked device", async () => {
		const edge = await fakeEdge({ deviceUsers: FAKE_TURN.user_id });
		(edge.deps as { localFirst?: (id: string) => boolean }).localFirst = () =>
			true;
		expect((await ask(edge, "nonsense")).status).toBe(401);
		edge.state.deviceRevoked = true;
		expect((await ask(edge)).status).toBe(403);
	});
});
