import { z } from "zod";

/**
 * A workspace host's slot grant: `ytwh1.<b64url {h,s,e}>.<b64url sig>`, an
 * Ed25519 signature by the edge's workspace host key (workspace-host-key.ts)
 * over `ytwh1.<payload>`. Enrollment gives one; the host presents it on
 * heartbeats and bundle downloads. The authority stays the workspace_host
 * row: a grant of a host that lost its slot or was revoked is refused there.
 * Its prefix and key differ from every turn box token, so neither ever
 * verifies as the other.
 */
const PREFIX = "ytwh1";
const MAX_LENGTH = 512;
export const WORKSPACE_HOST_GRANT_TTL_MS = 24 * 60 * 60 * 1000;
/** A grant with less than this left is replaced in the heartbeat answer. */
export const WORKSPACE_HOST_GRANT_REFRESH_MS = WORKSPACE_HOST_GRANT_TTL_MS / 2;

const payload = z
	.object({
		h: z.uuid(),
		s: z.number().int().min(1).max(64),
		e: z.number().int().positive(),
	})
	.strict();

export type WorkspaceHostGrant = {
	readonly hostId: string;
	readonly slot: number;
	readonly expiresAt: number;
};

const encoder = new TextEncoder();
const base64url = (bytes: Uint8Array) =>
	btoa(String.fromCharCode(...bytes))
		.replaceAll("+", "-")
		.replaceAll("/", "_")
		.replace(/=+$/, "");

function fromBase64url(text: string) {
	if (!/^[A-Za-z0-9_-]+$/.test(text)) return null;
	try {
		return Uint8Array.from(
			atob(text.replaceAll("-", "+").replaceAll("_", "/")),
			(char) => char.charCodeAt(0),
		);
	} catch {
		return null;
	}
}

const fromBase64 = (text: string) =>
	Uint8Array.from(atob(text), (char) => char.charCodeAt(0));

export async function issueWorkspaceHostGrant(
	signingKey: string,
	input: { readonly hostId: string; readonly slot: number },
	now = Date.now(),
) {
	const body = base64url(
		encoder.encode(
			JSON.stringify(
				payload.parse({
					h: input.hostId,
					s: input.slot,
					e: now + WORKSPACE_HOST_GRANT_TTL_MS,
				}),
			),
		),
	);
	const key = await crypto.subtle.importKey(
		"pkcs8",
		fromBase64(signingKey),
		{ name: "Ed25519" },
		false,
		["sign"],
	);
	const signature = new Uint8Array(
		await crypto.subtle.sign(
			"Ed25519",
			key,
			encoder.encode(`${PREFIX}.${body}`),
		),
	);
	return `${PREFIX}.${body}.${base64url(signature)}`;
}

/** The grant a value carries, or null when malformed, forged or expired. */
export async function verifyWorkspaceHostGrant(
	publicKey: string,
	value: string | null | undefined,
	now = Date.now(),
): Promise<WorkspaceHostGrant | null> {
	if (!value || value.length > MAX_LENGTH) return null;
	const parts = value.split(".");
	if (parts.length !== 3 || parts[0] !== PREFIX) return null;
	const [, body, signature] = parts as [string, string, string];
	const bodyBytes = fromBase64url(body);
	const signatureBytes = fromBase64url(signature);
	if (!bodyBytes || signatureBytes?.byteLength !== 64) return null;
	const key = await crypto.subtle.importKey(
		"spki",
		fromBase64(publicKey),
		{ name: "Ed25519" },
		false,
		["verify"],
	);
	const valid = await crypto.subtle.verify(
		"Ed25519",
		key,
		signatureBytes,
		encoder.encode(`${PREFIX}.${body}`),
	);
	if (!valid) return null;
	let parsed: z.ZodSafeParseResult<z.infer<typeof payload>>;
	try {
		parsed = payload.safeParse(JSON.parse(new TextDecoder().decode(bodyBytes)));
	} catch {
		return null;
	}
	if (!parsed.success || parsed.data.e <= now) return null;
	return {
		hostId: parsed.data.h,
		slot: parsed.data.s,
		expiresAt: parsed.data.e,
	};
}

/** The bearer token of an `authorization: Bearer ...` header, or null. */
export function presentedWorkspaceHostGrant(headers: Headers) {
	const match = /^Bearer (\S+)$/.exec(headers.get("authorization") ?? "");
	return match?.[1] ?? null;
}
