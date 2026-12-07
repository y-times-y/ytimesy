import { z } from "zod";
import {
	issueWorkspaceHostGrant,
	presentedWorkspaceHostGrant,
	verifyWorkspaceHostGrant,
	WORKSPACE_HOST_GRANT_REFRESH_MS,
	type WorkspaceHostGrant,
} from "../../domain/workspace-host-grant";
import {
	WORKSPACE_HOST_PATHS,
	type WorkspaceHostSlot,
	type WorkspaceHostTunnels,
} from "../../domain/workspace-host-protocol";
import type {
	WorkspaceHostClaim,
	WorkspaceFleetTotals,
	WorkspaceHostHeartbeat,
} from "../adapters/workspace-hosts";

/** The database side of the routes (adapters/workspace-hosts.ts, each call in its own scope). */
export type WorkspaceHostEdgeOps = {
	readonly consumeEnrollment: (
		digest: string,
		expiresAt: Date,
	) => Promise<boolean>;
	readonly claimSlot: (
		instanceId: string,
		slots: readonly WorkspaceHostSlot[],
	) => Promise<WorkspaceHostClaim>;
	/** False: the host lost its slot. True or the fleet's totals: recorded (the totals ride back in the answer). */
	readonly heartbeat: (
		hostId: string,
		heartbeat: WorkspaceHostHeartbeat,
		hostname?: string,
	) => Promise<boolean | WorkspaceFleetTotals>;
	readonly hostActive: (hostId: string) => Promise<boolean>;
};

export type WorkspaceHostBundle = {
	readonly url: string;
	readonly sha256: string;
	readonly version: string;
};

export type WorkspaceHostEdgeDeps = {
	/** Base64 PKCS8 Ed25519 (workspace-host-key.ts) and its base64 SPKI public half. */
	readonly signingKey: string;
	readonly publicKey: string;
	readonly tunnels: WorkspaceHostTunnels;
	/** The instance id STS vouches for under the workspace host role and audience, or null. */
	readonly verifyInstance: (headers: unknown) => Promise<string | null>;
	readonly tunnelToken: (tunnelId: string) => Promise<string>;
	readonly bundle: () => Promise<WorkspaceHostBundle | null>;
	readonly ops: WorkspaceHostEdgeOps;
	readonly now?: () => number;
	readonly log?: (message: string, details: Record<string, unknown>) => void;
};

const MAX_BODY_BYTES = 16 * 1024;
/** An STS signature is accepted about 15 minutes; its digest is kept a little longer. */
const ENROLLMENT_REMEMBERED_MS = 20 * 60 * 1000;
const NO_STORE = { "cache-control": "no-store" };

const heartbeatBody = z
	.object({
		capacity: z.number().int().min(0).max(4096),
		freeSlots: z.number().int().min(0).max(4096),
		/** A spot host about to be reclaimed says so; its freeSlots is 0, which is all placement needs (nothing is stored). */
		draining: z.boolean().optional(),
		version: z.string().min(1).max(128),
	})
	.strip();

const json = (body: unknown, status = 200) =>
	Response.json(body, { status, headers: NO_STORE });
const refuse = (error: string, status: number) => json({ error }, status);

async function readJson(request: Request): Promise<unknown | undefined> {
	const text = await request.text();
	if (new TextEncoder().encode(text).byteLength > MAX_BODY_BYTES)
		return undefined;
	try {
		return JSON.parse(text);
	} catch {
		return null;
	}
}

async function sha256Hex(text: string) {
	const digest = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(text),
	);
	return Array.from(new Uint8Array(digest), (byte) =>
		byte.toString(16).padStart(2, "0"),
	).join("");
}

/** The authorization header an enrollment carries: what makes it unique. */
function signatureOf(headers: unknown) {
	const value = (headers as { authorization?: unknown } | null)?.authorization;
	return typeof value === "string" ? value : null;
}

async function enroll(
	request: Request,
	deps: WorkspaceHostEdgeDeps,
	now: number,
) {
	const body = await readJson(request);
	if (body === undefined) return refuse("too-large", 413);
	const headers = (body as { headers?: unknown } | null)?.headers;
	const signature = signatureOf(headers);
	const instanceId = signature ? await deps.verifyInstance(headers) : null;
	if (!signature || !instanceId) return refuse("unauthorized", 401);
	const fresh = await deps.ops.consumeEnrollment(
		await sha256Hex(signature),
		new Date(now + ENROLLMENT_REMEMBERED_MS),
	);
	if (!fresh) return refuse("replayed", 401);
	const claim = await deps.ops.claimSlot(
		instanceId,
		deps.tunnels.slots.map(({ slot, hostname }) => ({ slot, hostname })),
	);
	if (claim.kind === "full") return refuse("full", 503);
	if (claim.kind === "revoked") return refuse("forbidden", 403);
	const tunnel = deps.tunnels.slots.find(({ slot }) => slot === claim.slot);
	if (!tunnel) return refuse("unavailable", 503);
	const origin = new URL(request.url).origin;
	return json({
		hostId: claim.hostId,
		slot: claim.slot,
		hostname: claim.hostname,
		tunnelToken: await deps.tunnelToken(tunnel.tunnelId),
		edgePublicKey: deps.publicKey,
		bundleUrl: `${origin}${WORKSPACE_HOST_PATHS.bundle}`,
		heartbeatUrl: `${origin}${WORKSPACE_HOST_PATHS.heartbeat}`,
		grant: await issueWorkspaceHostGrant(
			deps.signingKey,
			{ hostId: claim.hostId, slot: claim.slot },
			now,
		),
	});
}

async function heartbeat(
	request: Request,
	deps: WorkspaceHostEdgeDeps,
	grant: WorkspaceHostGrant,
	now: number,
) {
	const parsed = heartbeatBody.safeParse(await readJson(request));
	if (!parsed.success) return refuse("bad-request", 400);
	const hostname = deps.tunnels.slots.find(
		({ slot }) => slot === grant.slot,
	)?.hostname;
	const recorded = await deps.ops.heartbeat(
		grant.hostId,
		parsed.data,
		hostname,
	);
	if (!recorded) return refuse("forbidden", 403);
	const renewal =
		grant.expiresAt - now < WORKSPACE_HOST_GRANT_REFRESH_MS
			? {
					grant: await issueWorkspaceHostGrant(
						deps.signingKey,
						{ hostId: grant.hostId, slot: grant.slot },
						now,
					),
				}
			: {};
	return json({
		ok: true,
		...renewal,
		...(typeof recorded === "object" ? { fleet: recorded } : {}),
	});
}

async function bundle(deps: WorkspaceHostEdgeDeps, grant: WorkspaceHostGrant) {
	if (!(await deps.ops.hostActive(grant.hostId)))
		return refuse("forbidden", 403);
	const published = await deps.bundle();
	return published ? json(published) : refuse("not-published", 404);
}

/**
 * The workspace host API (/host/v1): enrollment by a signed STS request,
 * heartbeats and the program download by the slot grant enrollment gave.
 * Never a turn box route: a host's grant is refused under /box/v1, and a
 * box's proof (other role and audience) is refused here.
 */
export async function routeWorkspaceHostEdge(
	request: Request,
	deps: WorkspaceHostEdgeDeps,
): Promise<Response> {
	const now = (deps.now ?? Date.now)();
	const log =
		deps.log ?? ((message, details) => console.warn(message, details));
	const path = new URL(request.url).pathname;
	const method = {
		[WORKSPACE_HOST_PATHS.enroll]: "POST",
		[WORKSPACE_HOST_PATHS.heartbeat]: "POST",
		[WORKSPACE_HOST_PATHS.bundle]: "GET",
	}[path];
	if (!method) return new Response(null, { status: 404 });
	if (request.method !== method) return new Response(null, { status: 405 });
	try {
		if (path === WORKSPACE_HOST_PATHS.enroll)
			return await enroll(request, deps, now);
		const grant = await verifyWorkspaceHostGrant(
			deps.publicKey,
			presentedWorkspaceHostGrant(request.headers),
			now,
		);
		if (!grant) return refuse("unauthorized", 401);
		return path === WORKSPACE_HOST_PATHS.heartbeat
			? await heartbeat(request, deps, grant, now)
			: await bundle(deps, grant);
	} catch (error) {
		log("Workspace host request failed.", {
			path,
			error: error instanceof Error ? error.message : String(error),
		});
		return refuse("unavailable", 503);
	}
}
