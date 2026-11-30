import { expect, it } from "vitest";
import {
	tunnelTokenBindingName,
	workspaceHostTunnelToken,
} from "./workspace-host-protocol";

const slots = [
	{
		slot: 1,
		tunnelId: "11111111-1111-4111-8111-111111111111",
		hostname: "host-1.ws.example.test",
	},
	{
		slot: 2,
		tunnelId: "22222222-2222-4222-8222-222222222222",
		hostname: "host-2.ws.example.test",
	},
];

it("names each slot's connector token binding by its slot number", () => {
	expect(tunnelTokenBindingName(1)).toBe("WORKSPACE_HOST_TUNNEL_TOKEN_1");
	expect(tunnelTokenBindingName(12)).toBe("WORKSPACE_HOST_TUNNEL_TOKEN_12");
});

it("finds a tunnel's connector token in the slot's own binding, and nowhere else", () => {
	const env = {
		WORKSPACE_HOST_TUNNEL_TOKEN_1: "token-for-slot-1",
		WORKSPACE_HOST_TUNNEL_TOKEN_2: "token-for-slot-2",
		SOMETHING_ELSE: "never",
	};
	expect(workspaceHostTunnelToken(env, slots, slots[1].tunnelId)).toBe(
		"token-for-slot-2",
	);
	expect(workspaceHostTunnelToken(env, slots, slots[0].tunnelId)).toBe(
		"token-for-slot-1",
	);
});

it("answers null for an unknown tunnel, a missing binding or a blank one", () => {
	expect(workspaceHostTunnelToken({}, slots, slots[0].tunnelId)).toBeNull();
	expect(
		workspaceHostTunnelToken(
			{ WORKSPACE_HOST_TUNNEL_TOKEN_1: "  " },
			slots,
			slots[0].tunnelId,
		),
	).toBeNull();
	expect(
		workspaceHostTunnelToken(
			{ WORKSPACE_HOST_TUNNEL_TOKEN_1: "t" },
			slots,
			"99999999-9999-4999-8999-999999999999",
		),
	).toBeNull();
	expect(
		workspaceHostTunnelToken(
			{ WORKSPACE_HOST_TUNNEL_TOKEN_1: 5 as unknown as string },
			slots,
			slots[0].tunnelId,
		),
	).toBeNull();
});
