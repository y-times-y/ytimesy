import { nextAgentSessionMachineSlug } from "#/domain/agent-session";
import { WorkspaceId } from "#/domain/ids";
import {
	MachineOperationUnavailable,
	type MachineProviderKind,
} from "#/domain/machine-provider";
import { vmEdgeRouteKind } from "#/domain/vm-edge-routes";
import type { WorkspaceMachines } from "./workspace-machines";

/** Which provider a machine (by its plain id) or a machine about to be made (by its slug) is on. */
export type MachineProviderLookup = {
	readonly ofMachine: (id: WorkspaceId) => Promise<MachineProviderKind>;
	readonly ofNewMachine: (slug: string) => Promise<MachineProviderKind>;
};

/**
 * Every member of WorkspaceMachines must be routed below: a member added to
 * the interface fails the typecheck here until it is.
 */
const ROUTED = {
	keepAwakeForBackground: true,
	settleIdleTimeout: true,
	pause: true,
	runCapability: true,
	browser: true,
	computer: true,
	computerOff: true,
	applyNetworkPolicy: true,
	restoreRetainedSession: true,
	rebindRetainedSession: true,
	replacementSessionSlug: true,
	createProofWorkspace: true,
	snapshotAuthenticatedWorkspace: true,
	destroySnapshot: true,
	exec: true,
	writeTextFile: true,
	readTextFile: true,
	readFile: true,
	destroy: true,
	ensureRunning: true,
	isRunning: true,
	runSeconds: true,
	growMachine: true,
	exposeHttp: true,
	publishHttpRoute: true,
	listHttpRoutes: true,
	withdrawHttpRoutes: true,
	ensureEdgeAuthorizer: true,
	destroyOrphans: true,
	snapshotEnvironment: true,
	provisionSession: true,
	forkWorkspace: true,
	boxToolIdentities: true,
} as const satisfies Record<keyof WorkspaceMachines, true>;
void ROUTED;

function unavailable(operation: string): never {
	throw new MachineOperationUnavailable("ec2", operation);
}

/**
 * Sends each machine call to the provider its machine is on. Freestyle
 * machines get exactly the Freestyle call they got before; an EC2 machine
 * gets the EC2 host for exec, files, start, pause, fork, provision, destroy
 * and preview routes, and a MachineOperationUnavailable for capabilities,
 * snapshots and a restricted network policy. Its desktop viewer is reached
 * through its host, so publishing the desktop's route is a no-op there.
 * Account-wide calls (snapshots, orphans, proof machines, forward auth) stay
 * on Freestyle. Retention has nothing retained for an EC2 machine: its
 * lookups answer "none" rather than failing the chat's start.
 */
export function providerDispatchingWorkspaceMachines(input: {
	readonly freestyle: WorkspaceMachines;
	readonly ec2: WorkspaceMachines;
	readonly lookup: MachineProviderLookup;
}): WorkspaceMachines {
	const { freestyle, ec2, lookup } = input;
	// Machines this object just made: their row may not name them yet.
	const made = new Map<string, MachineProviderKind>();
	const providerOf = async (id: WorkspaceId) =>
		made.get(id) ?? (await lookup.ofMachine(id));
	const onEc2 = async (id: WorkspaceId) => (await providerOf(id)) === "ec2";
	const on = async (id: WorkspaceId) => ((await onEc2(id)) ? ec2 : freestyle);
	const remember = (id: WorkspaceId, provider: MachineProviderKind) => {
		made.set(id, provider);
		return id;
	};

	/** The routed member, only where Freestyle has one: a capability probe answers as before. */
	const optional = <K extends keyof WorkspaceMachines>(
		key: K,
		route: (
			own: NonNullable<WorkspaceMachines[K]>,
		) => NonNullable<WorkspaceMachines[K]>,
	): Partial<Pick<WorkspaceMachines, K>> => {
		const own = freestyle[key];
		return own
			? ({ [key]: route(own as NonNullable<WorkspaceMachines[K]>) } as Pick<
					WorkspaceMachines,
					K
				>)
			: {};
	};

	const freestyleOnly = <K extends keyof WorkspaceMachines>(key: K) =>
		freestyle[key]
			? ({ [key]: freestyle[key] } as Pick<WorkspaceMachines, K>)
			: {};

	const ec2Member = <K extends keyof WorkspaceMachines>(
		key: K,
		operation: string,
	) => {
		const member = ec2[key];
		if (!member) unavailable(operation);
		return member as NonNullable<WorkspaceMachines[K]>;
	};

	const previewOperation = "Preview";

	return {
		createProofWorkspace: freestyle.createProofWorkspace,
		destroySnapshot: freestyle.destroySnapshot,
		destroyOrphans: freestyle.destroyOrphans,
		...freestyleOnly("snapshotAuthenticatedWorkspace"),
		...freestyleOnly("ensureEdgeAuthorizer"),
		exec: async (id, command, timeoutMs) =>
			(await on(id)).exec(id, command, timeoutMs),
		writeTextFile: async (id, path, contents) =>
			(await on(id)).writeTextFile(id, path, contents),
		readTextFile: async (id, path) => (await on(id)).readTextFile(id, path),
		destroy: async (id) => (await on(id)).destroy(id),
		ensureRunning: async (id) => (await on(id)).ensureRunning(id),
		isRunning: async (id) => (await on(id)).isRunning(id),
		exposeHttp: async (id, port, hostname) => {
			if (!(await onEc2(id))) return freestyle.exposeHttp(id, port, hostname);
			if (vmEdgeRouteKind(hostname) === "desk") return `https://${hostname}`;
			return unavailable(previewOperation);
		},
		snapshotEnvironment: async (id, slug, size) =>
			(await on(id)).snapshotEnvironment(id, slug, size),
		provisionSession: async (slug, snapshotId, size) => {
			const provider = await lookup.ofNewMachine(slug);
			const target = provider === "ec2" ? ec2 : freestyle;
			return remember(
				await target.provisionSession(slug, snapshotId, size),
				provider,
			);
		},
		...optional(
			"runSeconds",
			(own) => async (id) => ((await onEc2(id)) ? null : own(id)),
		),
		...optional(
			"growMachine",
			(own) => async (id, size, userId) =>
				(await onEc2(id)) ? { kind: "fixed-size" } : own(id, size, userId),
		),
		...optional(
			"readFile",
			(own) => async (id, path) =>
				(await onEc2(id))
					? ec2Member("readFile", "Reading files")(id, path)
					: own(id, path),
		),
		...optional(
			"pause",
			(own) => async (id) =>
				(await onEc2(id)) ? ec2Member("pause", "Pausing")(id) : own(id),
		),
		...optional("forkWorkspace", (own) => async (source, slug, size) => {
			if (!(await onEc2(source))) return own(source, slug, size);
			const forked = await ec2Member("forkWorkspace", "Forking")(
				source,
				slug,
				size,
			);
			remember(forked.vm, "ec2");
			return forked;
		}),
		// An EC2 host never pauses a workspace on its own: nothing to keep awake.
		...optional("keepAwakeForBackground", (own) => async (id) => {
			if (!(await onEc2(id))) await own(id);
		}),
		...optional("settleIdleTimeout", (own) => async (id) => {
			if (!(await onEc2(id))) await own(id);
		}),
		...optional(
			"runCapability",
			(own) => async (id, request, signal) =>
				(await onEc2(id))
					? unavailable("Language, debugger and browser tools")
					: own(id, request, signal),
		),
		// Open internet is what an EC2 container has; anything narrower is refused, never silently dropped.
		...optional("applyNetworkPolicy", (own) => async (id, policy) => {
			if (!(await onEc2(id))) return own(id, policy);
			if (policy.mode !== "full") unavailable("Restricted internet access");
		}),
		...optional(
			"restoreRetainedSession",
			(own) => async (userId, sessionId, oldVmId) =>
				(await onEc2(WorkspaceId(oldVmId)))
					? null
					: own(userId, sessionId, oldVmId),
		),
		...optional(
			"rebindRetainedSession",
			(own) => async (sessionId, fromVmId, toVmId) => {
				if (!(await onEc2(WorkspaceId(fromVmId))))
					await own(sessionId, fromVmId, toVmId);
			},
		),
		...optional(
			"replacementSessionSlug",
			(own) => async (sessionId, oldVmId) =>
				(await onEc2(WorkspaceId(oldVmId)))
					? nextAgentSessionMachineSlug(sessionId, oldVmId)
					: own(sessionId, oldVmId),
		),
		...optional(
			"publishHttpRoute",
			(own) => async (id, route) =>
				(await onEc2(id))
					? ec2Member("publishHttpRoute", previewOperation)(id, route)
					: own(id, route),
		),
		...optional(
			"listHttpRoutes",
			(own) => async (id) =>
				(await onEc2(id))
					? ec2Member("listHttpRoutes", previewOperation)(id)
					: own(id),
		),
		...optional(
			"withdrawHttpRoutes",
			(own) => async (id, kinds, port) =>
				(await onEc2(id))
					? ec2Member("withdrawHttpRoutes", previewOperation)(id, kinds, port)
					: own(id, kinds, port),
		),
		// The runner box's workspace tools stay on the edge for an EC2 machine (mint grants nothing).
		...optional("boxToolIdentities", (own) => ({
			mint: async (id, linuxUser, record) =>
				(await onEc2(id)) ? null : own.mint(id, linuxUser, record),
			revoke: own.revoke,
		})),
	};
}
