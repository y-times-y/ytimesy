import type { UnsavedEc2Chat } from "#/server/services/workspace-host-scaling";
import { Ec2WorkspaceHostError } from "./client";

type Outcome = "saved" | "unchanged" | "no-repository" | "failed";

type Deps = {
	readonly describe: (
		id: string,
	) => Promise<{ state: "running" | "paused" | "missing" }>;
	/** Every host and whether it answered. */
	readonly health: () => Promise<readonly { health: unknown }[]>;
	readonly markSaved: (sessionId: string, at: Date) => Promise<void>;
	/** Pushes the work tree (saveEc2WorkInProgress). */
	readonly save: () => Promise<Outcome>;
	readonly log?: (line: string) => void;
};

/**
 * Whether the chat's workspace is gone: a host says so, or no host has the id
 * while every host answered (the client's lookup reads an unreachable host as
 * "not there", so a 404 alone proves nothing). Throws when it cannot tell.
 */
async function workspaceGone(chat: UnsavedEc2Chat, deps: Deps) {
	try {
		return (await deps.describe(chat.providerRef)).state === "missing";
	} catch (error) {
		if (!(error instanceof Ec2WorkspaceHostError) || error.status !== 404)
			throw error;
		const hosts = await deps.health();
		if (hosts.length === 0 || !hosts.every((host) => host.health))
			throw error;
		return true;
	}
}

/**
 * The scale-down save of one chat. A workspace that no longer exists (its
 * spot host was replaced) holds nothing to lose, and the chat's next turn
 * recreates it (recreateLostEc2Workspace, from its saved ref when there is
 * one): it is marked saved so it stops holding the host up. A workspace that
 * is there but cannot be pushed stays "failed", and so keeps the host up.
 */
export async function checkpointForScaleDown(
	chat: UnsavedEc2Chat,
	deps: Deps,
): Promise<Outcome> {
	try {
		if (await workspaceGone(chat, deps)) {
			await deps.markSaved(chat.id, new Date());
			(deps.log ?? console.log)(
				JSON.stringify({ event: "ec2.wip_workspace_gone", count: 1 }),
			);
			return "unchanged";
		}
	} catch {
		return "failed";
	}
	return deps.save();
}
