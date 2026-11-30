import { describe, expect, it } from "vitest";
import {
	derivedWorkspaceHostSigningKey,
	workspaceHostPublicKey,
	workspaceHostSigningKey,
} from "./workspace-host-key";

const root = "r".repeat(40);

async function signs(signingKey: string, publicKey: string) {
	const key = await crypto.subtle.importKey(
		"pkcs8",
		Uint8Array.from(atob(signingKey), (c) => c.charCodeAt(0)),
		{ name: "Ed25519" },
		false,
		["sign"],
	);
	const verifier = await crypto.subtle.importKey(
		"spki",
		Uint8Array.from(atob(publicKey), (c) => c.charCodeAt(0)),
		{ name: "Ed25519" },
		false,
		["verify"],
	);
	const data = new TextEncoder().encode("GET\n/health");
	const signature = await crypto.subtle.sign("Ed25519", key, data);
	return crypto.subtle.verify("Ed25519", verifier, signature, data);
}

describe("workspace host signing key", () => {
	it("derives the same Ed25519 key from the same root, and another from another root", () => {
		const key = derivedWorkspaceHostSigningKey(root);
		expect(key).toMatch(/^[A-Za-z0-9+/]{64}$/);
		expect(derivedWorkspaceHostSigningKey(root)).toBe(key);
		expect(derivedWorkspaceHostSigningKey("s".repeat(40))).not.toBe(key);
	});

	it("gives a public key (base64 SPKI DER) that verifies the derived key's signatures", async () => {
		const key = derivedWorkspaceHostSigningKey(root);
		const publicKey = await workspaceHostPublicKey(key);
		expect(publicKey).toMatch(/^[A-Za-z0-9+/]{59}=$/);
		expect(await signs(key, publicKey)).toBe(true);
	});

	it("prefers an explicit key, else derives from BETTER_AUTH_SECRET, else none", () => {
		const explicit = derivedWorkspaceHostSigningKey("e".repeat(40));
		expect(
			workspaceHostSigningKey({
				YTIMESY_WORKSPACE_HOST_SIGNING_KEY: explicit,
				BETTER_AUTH_SECRET: root,
			}),
		).toBe(explicit);
		expect(workspaceHostSigningKey({ BETTER_AUTH_SECRET: root })).toBe(
			derivedWorkspaceHostSigningKey(root),
		);
		expect(
			workspaceHostSigningKey({
				YTIMESY_WORKSPACE_HOST_SIGNING_KEY: "short",
				BETTER_AUTH_SECRET: "short",
			}),
		).toBeNull();
		expect(workspaceHostSigningKey({})).toBeNull();
	});
});
