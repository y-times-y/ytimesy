import { hkdfSync } from "node:crypto";

/**
 * The edge's Ed25519 key for workspace hosts: it signs every request to a
 * host ("workspace host v1") and the hosts' slot grants. It is derived from
 * the edge's signing root (BETTER_AUTH_SECRET) with HKDF under its own label,
 * so no new secret exists; a host learns the public half when it enrolls.
 * YTIMESY_WORKSPACE_HOST_SIGNING_KEY, when set, still wins (hosts started
 * by hand with that key's public half keep working).
 */
const LABEL = "workspace-host-v1";
/** PKCS#8 DER of an Ed25519 private key, before its 32-byte seed. */
const PKCS8_ED25519_PREFIX = Buffer.from(
	"302e020100300506032b657004220420",
	"hex",
);
/** A base64 PKCS8 DER Ed25519 private key is 48 bytes: 64 base64 characters. */
const SIGNING_KEY = /^[A-Za-z0-9+/]{64}$/;
const MIN_ROOT_LENGTH = 32;

/** Base64 PKCS#8 DER, the shape YTIMESY_WORKSPACE_HOST_SIGNING_KEY has. */
export function derivedWorkspaceHostSigningKey(root: string) {
	const seed = Buffer.from(hkdfSync("sha256", root, "", LABEL, 32));
	return Buffer.concat([PKCS8_ED25519_PREFIX, seed]).toString("base64");
}

/** Base64 SPKI DER, what a host's WORKSPACE_HOST_PUBLIC_KEY holds. */
export async function workspaceHostPublicKey(signingKey: string) {
	const key = await crypto.subtle.importKey(
		"pkcs8",
		Uint8Array.from(atob(signingKey), (char) => char.charCodeAt(0)),
		{ name: "Ed25519" },
		true,
		["sign"],
	);
	const jwk = await crypto.subtle.exportKey("jwk", key);
	const publicKey = await crypto.subtle.importKey(
		"jwk",
		{ kty: "OKP", crv: "Ed25519", x: jwk.x },
		{ name: "Ed25519" },
		true,
		["verify"],
	);
	const spki = new Uint8Array(
		(await crypto.subtle.exportKey("spki", publicKey)) as ArrayBuffer,
	);
	return btoa(String.fromCharCode(...spki));
}

/** The explicit key, else the one derived from the signing root, else null (EC2 workspaces off). */
export function workspaceHostSigningKey(env: {
	readonly YTIMESY_WORKSPACE_HOST_SIGNING_KEY?: string;
	readonly BETTER_AUTH_SECRET?: string;
}): string | null {
	const explicit = (env.YTIMESY_WORKSPACE_HOST_SIGNING_KEY ?? "").trim();
	if (SIGNING_KEY.test(explicit)) return explicit;
	const root = env.BETTER_AUTH_SECRET ?? "";
	return root.length >= MIN_ROOT_LENGTH
		? derivedWorkspaceHostSigningKey(root)
		: null;
}
