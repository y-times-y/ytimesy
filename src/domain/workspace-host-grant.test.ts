import { describe, expect, it } from "vitest";
import {
	issueWorkspaceHostGrant,
	verifyWorkspaceHostGrant,
	WORKSPACE_HOST_GRANT_TTL_MS,
} from "./workspace-host-grant";
import {
	derivedWorkspaceHostSigningKey,
	workspaceHostPublicKey,
} from "./workspace-host-key";

const signingKey = derivedWorkspaceHostSigningKey("r".repeat(40));
const hostId = "0b8f6a52-4c0e-4f7a-9d1e-2a3b4c5d6e7f";

describe("workspace host grant", () => {
	it("verifies with the edge's public key until it expires", async () => {
		const publicKey = await workspaceHostPublicKey(signingKey);
		const grant = await issueWorkspaceHostGrant(
			signingKey,
			{ hostId, slot: 3 },
			1_000,
		);
		expect(grant.startsWith("ytwh1.")).toBe(true);
		expect(await verifyWorkspaceHostGrant(publicKey, grant, 2_000)).toEqual({
			hostId,
			slot: 3,
			expiresAt: 1_000 + WORKSPACE_HOST_GRANT_TTL_MS,
		});
		expect(
			await verifyWorkspaceHostGrant(
				publicKey,
				grant,
				1_000 + WORKSPACE_HOST_GRANT_TTL_MS,
			),
		).toBeNull();
	});

	it("refuses another key's grant, a changed payload and garbage", async () => {
		const otherPublic = await workspaceHostPublicKey(
			derivedWorkspaceHostSigningKey("o".repeat(40)),
		);
		const publicKey = await workspaceHostPublicKey(signingKey);
		const grant = await issueWorkspaceHostGrant(
			signingKey,
			{ hostId, slot: 1 },
			0,
		);
		expect(await verifyWorkspaceHostGrant(otherPublic, grant, 1)).toBeNull();
		const [prefix, , signature] = grant.split(".");
		const forged = `${prefix}.${btoa(JSON.stringify({ h: hostId, s: 2, e: 9e15 })).replace(/=+$/, "")}.${signature}`;
		expect(await verifyWorkspaceHostGrant(publicKey, forged, 1)).toBeNull();
		for (const value of [null, "", "ytbi1.a.b", "ytwh1.%%%.x"])
			expect(await verifyWorkspaceHostGrant(publicKey, value, 1)).toBeNull();
	});
});
