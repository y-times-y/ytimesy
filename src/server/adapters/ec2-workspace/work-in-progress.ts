import { Effect } from "effect";
import type { WorkspaceId } from "#/domain/ids";
import type { MachineSizeId } from "#/domain/machine-size";
import { posixShellQuoted } from "#/domain/posix-command";
import { loadTenantProjectCheckout } from "#/server/services/project-workspace";
import { ec2CheckoutOf } from "#/server/services/workspace-placement";
import { database } from "../database";
import { githubInstallationAccessToken } from "../github/installation-token";
import { type Ec2WorkspaceMachines, ec2WorkspaceResources } from "./client";
import { ec2WorkspaceHostConfig } from "./live";
import { placementEc2Client } from "./placement-live";

/**
 * Where an EC2 chat's unsaved work is kept: a hidden ref in its own
 * repository (never a branch, so it shows in no list). The host pushes a
 * commit of the whole work tree there, its uncommitted and unpushed work
 * included, and pushes it again when its spot instance gets its two-minute
 * notice (infra/workspace-host/server.mjs, shutdownOnce). A checkpoint
 * cannot do this for a large repository: it refuses history over 20 MB.
 */
export function ec2WorkInProgressRef(sessionId: string) {
	return `refs/ytimesy/wip/${sessionId}`;
}

/** Whether `vm` is the machine made for this chat (`ytimesy-ag-` and the first 16 hex digits of its id): a helper may share its parent's instead. */
export function ownsEc2Machine(sessionId: string, vm: string) {
	return vm === `ytimesy-ag-${sessionId.replaceAll("-", "").slice(0, 16)}`;
}

type Ec2Session = {
	readonly id: string;
	readonly userId: string;
	readonly projectId: string;
};

type Deps = {
	readonly ec2: Pick<Ec2WorkspaceMachines, "checkpoint" | "createWorkspace">;
	/** The chat's primary repository and a token for it. */
	readonly repository: (
		session: Ec2Session,
		contents: "read" | "write",
	) => Promise<{
		readonly fullName: string;
		readonly branch: string;
		readonly token: string;
		/** Its folder on the machines; its name when left out. */
		readonly folder?: string;
	} | null>;
	/** Whether the ref exists on GitHub. */
	readonly refExists: (
		fullName: string,
		ref: string,
		token: string,
	) => Promise<boolean>;
	/** The ref's files as GitHub's tarball (gzip, one top folder), or null. */
	readonly tarball?: (
		fullName: string,
		ref: string,
		token: string,
	) => Promise<Uint8Array | null>;
	readonly log?: (line: string) => void;
	/**
	 * Records that the chat's work tree was pushed (the save began at
	 * `startedAt`): host scaling sets the group to 0 only for saved chats.
	 * A failure here is logged and never fails the save.
	 */
	readonly saved?: (sessionId: string, startedAt: Date) => Promise<void>;
};

/** The ledger write behind host scaling's check: a write after `startedAt` is not covered by the save. */
export async function markEc2WorkInProgressSaved(
	sessionId: string,
	startedAt: Date,
) {
	await database().query(
		`/* markEc2WorkInProgressSaved */ update agent_session set ec2_wip_saved_at=$2
		 where id=$1 and (ec2_wip_saved_at is null or ec2_wip_saved_at < $2)`,
		[sessionId, startedAt],
	);
}

/**
 * Pushes the chat's work tree to its work-in-progress ref, at the end of
 * every turn on EC2. It also names the target the host saves again on a spot
 * notice (its token lasts about an hour; a chat idle longer has nothing new
 * to save). Never throws: a failed save is logged.
 */
export async function saveEc2WorkInProgress(
	session: Ec2Session & { readonly providerRef: string },
	deps: Deps,
): Promise<"saved" | "unchanged" | "no-repository" | "failed"> {
	try {
		const repository = await deps.repository(session, "write");
		if (!repository) return "no-repository";
		const startedAt = new Date();
		const result = await deps.ec2.checkpoint(
			session.providerRef as WorkspaceId,
			{
				remote: `https://github.com/${repository.fullName}.git`,
				ref: ec2WorkInProgressRef(session.id),
				token: repository.token,
				message: `ytimesy: work in progress of chat ${session.id}`,
			},
		);
		const outcome = result.pushed ? "saved" : "unchanged";
		await deps.saved?.(session.id, startedAt).catch((error: unknown) =>
			console.warn("The work-in-progress ledger write failed.", {
				session: session.id,
				error: error instanceof Error ? error.message : String(error),
			}),
		);
		(deps.log ?? console.log)(
			JSON.stringify({
				event: "ec2.wip_saved",
				session: session.id,
				outcome,
				commit: result.commit?.slice(0, 12) ?? null,
			}),
		);
		return outcome;
	} catch (error) {
		console.warn("The EC2 work-in-progress save failed.", {
			session: session.id,
			error: error instanceof Error ? error.message : String(error),
		});
		return "failed";
	}
}

/**
 * Makes a lost EC2 workspace again (its spot host was reclaimed) under the
 * same id, on a host that has room: the repository checked out as when it was
 * placed, and the chat's work-in-progress tree restored over it when one was
 * saved. Null when the chat has no repository; throws when no host can take
 * it (the caller then moves the chat to Freestyle).
 */
export async function recreateLostEc2Workspace(
	session: Ec2Session & {
		readonly providerRef: string;
		readonly machineSize?: MachineSizeId;
	},
	deps: Deps,
): Promise<{ providerRef: string; restoredWork: boolean } | null> {
	const repository = await deps.repository(session, "read");
	if (!repository) return null;
	const wipRef = ec2WorkInProgressRef(session.id);
	const restoredWork = await deps.refExists(
		repository.fullName,
		wipRef,
		repository.token,
	);
	const providerRef = await deps.ec2.createWorkspace({
		id: session.providerRef,
		...ec2WorkspaceResources(session.machineSize),
		checkout: {
			...ec2CheckoutOf(repository, repository.token),
			...(restoredWork ? { wipRef } : {}),
		},
	});
	(deps.log ?? console.log)(
		JSON.stringify({
			event: "ec2.workspace_recreated",
			session: session.id,
			restoredWork,
		}),
	);
	return { providerRef, restoredWork };
}

/** The live dependencies, or null when this deployment has no EC2 hosts. */
export function liveEc2WorkInProgress(
	env: Parameters<typeof ec2WorkspaceHostConfig>[0] = process.env,
): Deps | null {
	const config = ec2WorkspaceHostConfig(env);
	if (!config) return null;
	return {
		ec2: placementEc2Client(config),
		saved: markEc2WorkInProgressSaved,
		repository: async ({ userId, projectId, id }, contents) => {
			const checkout = await Effect.runPromise(
				loadTenantProjectCheckout({ userId, projectId, sessionId: id }),
			);
			if (!checkout) return null;
			const token = await githubInstallationAccessToken(
				checkout.installationId,
				{ repositoryNames: [checkout.name], contents },
			);
			return {
				fullName: checkout.fullName,
				folder: checkout.folder,
				branch: checkout.branch,
				token,
			};
		},
		refExists: async (fullName, ref, token) => {
			const response = await fetch(
				`https://api.github.com/repos/${fullName}/git/${ref.replace(/^refs\//, "ref/")}`,
				{
					headers: {
						authorization: `Bearer ${token}`,
						accept: "application/vnd.github+json",
						"user-agent": "ytimesy",
					},
					signal: AbortSignal.timeout(10_000),
				},
			);
			return response.ok;
		},
		tarball: async (fullName, ref, token) => {
			const headers = {
				authorization: `Bearer ${token}`,
				accept: "application/vnd.github+json",
				"user-agent": "ytimesy",
			};
			// The tarball endpoint takes a commit, not a hidden ref.
			const refResponse = await fetch(
				`https://api.github.com/repos/${fullName}/git/${ref.replace(/^refs\//, "ref/")}`,
				{ headers, signal: AbortSignal.timeout(10_000) },
			);
			if (!refResponse.ok) return null;
			const sha = ((await refResponse.json()) as { object?: { sha?: string } })
				.object?.sha;
			if (!sha || !/^[0-9a-f]{40,64}$/.test(sha)) return null;
			const response = await fetch(
				`https://api.github.com/repos/${fullName}/tarball/${sha}`,
				{ headers, signal: AbortSignal.timeout(60_000) },
			);
			if (!response.ok) return null;
			return new Uint8Array(await response.arrayBuffer());
		},
	};
}

/** The largest work-in-progress tarball carried onto a Freestyle copy. */
const MAX_TARBALL_BYTES = 48 * 1024 * 1024;

/**
 * Puts an EC2 chat's saved work-in-progress files onto the Freestyle copy it
 * moved to when no EC2 host could take it (spot capacity ran out,
 * 2026-12-01): the files of its last saved tree are written over the copy's
 * checkout, so the work is there even when the repository is too large for
 * a checkpoint. Files deleted since are not removed. False when nothing was
 * saved; never throws (logged).
 */
export async function restoreEc2WorkInProgressOnFreestyle(
	session: Ec2Session,
	target: {
		readonly writeTextFile: (path: string, text: string) => Promise<void>;
		readonly exec: (
			command: string,
			timeoutMs: number,
		) => Promise<{ exitCode: number; stderr: string }>;
	},
	/** The Freestyle checkout's directory for a repository. */
	directoryOf: (repository: {
		readonly fullName: string;
		readonly folder?: string;
	}) => string,
	deps: Deps,
): Promise<boolean> {
	try {
		const repository = await deps.repository(session, "read");
		if (!repository || !deps.tarball) return false;
		const bytes = await deps.tarball(
			repository.fullName,
			ec2WorkInProgressRef(session.id),
			repository.token,
		);
		if (!bytes) return false;
		if (bytes.byteLength > MAX_TARBALL_BYTES)
			throw new Error("The saved work is over the 48 MiB transfer limit.");
		const transfer = `/tmp/ytimesy-wip-${session.id}.tgz.b64`;
		await target.writeTextFile(transfer, Buffer.from(bytes).toString("base64"));
		const directory = posixShellQuoted(directoryOf(repository));
		const result = await target.exec(
			`set -eu; test -d ${directory}; base64 -d < ${posixShellQuoted(transfer)} | tar -xz --strip-components=1 -C ${directory}; rm -f ${posixShellQuoted(transfer)}`,
			120_000,
		);
		if (result.exitCode !== 0)
			throw new Error(`Unpacking failed: ${result.stderr.slice(-200)}`);
		(deps.log ?? console.log)(
			JSON.stringify({
				event: "ec2.wip_restored_on_freestyle",
				session: session.id,
				bytes: bytes.byteLength,
			}),
		);
		return true;
	} catch (error) {
		console.warn(
			"The EC2 work in progress could not be restored on Freestyle.",
			{
				session: session.id,
				error: error instanceof Error ? error.message : String(error),
			},
		);
		return false;
	}
}

/**
 * The turn-end save of a root chat whose machine is on EC2 (the turn's
 * workspace says so). Nothing happens without EC2 hosts configured.
 */
export async function saveEc2WorkInProgressAtTurnEnd(
	session: Ec2Session & { readonly providerRef: string },
	deps: Deps | null = liveEc2WorkInProgress(),
) {
	if (!deps) return "off" as const;
	return saveEc2WorkInProgress(session, deps);
}
