import { ec2PreviewDomain } from "#/domain/ec2-preview";
import type { WorkspaceId } from "#/domain/ids";
import {
	ec2WorkspaceHosts,
	type MachineProviderKind,
	sessionIdRangeOfMachineSlug,
} from "#/domain/machine-provider";
import { workspaceHostSigningKey } from "#/domain/workspace-host-key";
import {
	type MachineProviderLookup,
	providerDispatchingWorkspaceMachines,
} from "#/server/services/provider-workspace-machines";
import type { WorkspaceMachines } from "#/server/services/workspace-machines";
import { database } from "../database";
import { liveWorkspaceHostUrls } from "../workspace-hosts";
import {
	createEc2WorkspaceMachines,
	type Ec2WorkspaceMachines,
} from "./client";

/** A machine with no EC2 row may be one made a moment ago elsewhere: asked again after this. */
const NOT_EC2_FOR_MS = 30_000;
const WARN_EVERY_MS = 60_000;
/** The enrolled host list is read at most this often per isolate (like the client's health cache). */
const HOST_LIST_FOR_MS = 10_000;

type Ec2Settings = {
	readonly YTIMESY_EC2_WORKSPACE_HOSTS?: string;
	readonly YTIMESY_WORKSPACE_HOST_SIGNING_KEY?: string;
	readonly YTIMESY_WORKSPACE_HOSTS_FROM_DATABASE?: string;
	readonly BETTER_AUTH_SECRET?: string;
	readonly YTIMESY_EC2_PREVIEW_DOMAIN?: string;
	/** "off" stops new workspaces preferring a Firecracker host; anything else (or unset) prefers one when it has room. */
	readonly YTIMESY_EC2_PREFER_FIRECRACKER?: string;
};

type RunInDatabase = <T>(query: () => Promise<T>) => Promise<T>;

let enrolledHosts:
	| { at: number; hosts: Promise<readonly string[]> }
	| undefined;
let lastEnrolledHosts: readonly string[] = [];
let lastHostListWarning = 0;

/** The enrolled, live hosts (workspace_host), cached; a failed read keeps the last list. */
function enrolledHostList(run: RunInDatabase) {
	return () => {
		if (!enrolledHosts || Date.now() - enrolledHosts.at >= HOST_LIST_FOR_MS)
			enrolledHosts = {
				at: Date.now(),
				hosts: run(liveWorkspaceHostUrls).then(
					(hosts) => {
						lastEnrolledHosts = hosts;
						return hosts;
					},
					(error: unknown) => {
						if (Date.now() - lastHostListWarning >= WARN_EVERY_MS) {
							lastHostListWarning = Date.now();
							console.warn(
								"The workspace host list read failed; using the last one.",
								{
									error: error instanceof Error ? error.message : String(error),
								},
							);
						}
						return lastEnrolledHosts;
					},
				),
			};
		return enrolledHosts.hosts;
	};
}

/**
 * The EC2 hosts and key, or null when this deployment has no EC2 workspaces
 * configured. With YTIMESY_WORKSPACE_HOSTS_FROM_DATABASE=1 the hosts are the
 * enrolled ones (listHosts); otherwise the fixed YTIMESY_EC2_WORKSPACE_HOSTS
 * list (tests, development). The key is derived from the signing root unless
 * set explicitly.
 */
export function ec2WorkspaceHostConfig(
	env: Ec2Settings,
	run: RunInDatabase = (query) => query(),
): {
	readonly hosts: readonly string[];
	readonly signingKey: string;
	readonly listHosts?: () => Promise<readonly string[]>;
	readonly previewDomain?: string;
	readonly preferRuntime?: "firecracker";
} | null {
	const signingKey = workspaceHostSigningKey(env);
	if (!signingKey) return null;
	const previewDomain = ec2PreviewDomain(env.YTIMESY_EC2_PREVIEW_DOMAIN);
	const preview = {
		...(previewDomain ? { previewDomain } : {}),
		...(env.YTIMESY_EC2_PREFER_FIRECRACKER === "off"
			? {}
			: { preferRuntime: "firecracker" as const }),
	};
	if (env.YTIMESY_WORKSPACE_HOSTS_FROM_DATABASE === "1")
		return {
			hosts: [],
			listHosts: enrolledHostList(run),
			signingKey,
			...preview,
		};
	const hosts = ec2WorkspaceHosts(env.YTIMESY_EC2_WORKSPACE_HOSTS);
	return hosts.length ? { hosts, signingKey, ...preview } : null;
}

let shared: { key: string; machines: Ec2WorkspaceMachines } | undefined;

/**
 * The EC2 client for callers that need what only it has (the terminal, the
 * desktop viewer, preview forwarding); one per isolate and configuration,
 * so the host each workspace is on stays remembered. Null without EC2 hosts.
 */
export function ec2WorkspaceMachinesFromEnv(
	env: Ec2Settings = process.env,
): Ec2WorkspaceMachines | null {
	const config = ec2WorkspaceHostConfig(env);
	if (!config) return null;
	const key = JSON.stringify(config);
	if (shared?.key !== key)
		shared = { key, machines: createEc2WorkspaceMachines(config) };
	return shared.machines;
}

/** Whether a chat row on EC2 names this machine (its own, or the parent a reader shares). */
async function machineOnEc2(id: string) {
	const result = await database().query(
		`/* machineOnEc2 */ select 1 from agent_session
		 where provider_ref=$1 and machine_provider='ec2' limit 1`,
		[id],
	);
	return result.rows.length > 0;
}

/** Whether the chat a new machine slug belongs to was placed on EC2. */
async function newMachineOnEc2(slug: string) {
	const range = sessionIdRangeOfMachineSlug(slug);
	if (!range) return false;
	const result = await database().query(
		`/* newMachineOnEc2 */ select 1 from agent_session
		 where id between $1::uuid and $2::uuid and machine_provider='ec2' limit 1`,
		[range.from, range.to],
	);
	return result.rows.length > 0;
}

let lastWarning = 0;
/** A failed lookup is logged (at most once a minute) and the call goes to Freestyle, as before EC2. */
function warnLookupFailed(error: unknown) {
	if (Date.now() - lastWarning < WARN_EVERY_MS) return;
	lastWarning = Date.now();
	console.warn("The machine provider lookup failed; using Freestyle.", {
		error: error instanceof Error ? error.message : String(error),
	});
}

const onEc2ByMachine = new Map<string, number>();

/** The database lookup, cached per isolate: a machine on EC2 stays there, one not on EC2 is asked again later. */
export function databaseMachineProviderLookup(
	run: <T>(query: () => Promise<T>) => Promise<T> = (query) => query(),
): MachineProviderLookup {
	const ask = async (
		question: () => Promise<boolean>,
	): Promise<MachineProviderKind> => {
		try {
			return (await run(question)) ? "ec2" : "freestyle";
		} catch (error) {
			warnLookupFailed(error);
			return "freestyle";
		}
	};
	return {
		ofMachine: async (id: WorkspaceId) => {
			const seen = onEc2ByMachine.get(id);
			if (seen === Number.POSITIVE_INFINITY) return "ec2";
			if (seen !== undefined && Date.now() - seen < NOT_EC2_FOR_MS)
				return "freestyle";
			const provider = await ask(() => machineOnEc2(id));
			onEc2ByMachine.set(
				id,
				provider === "ec2" ? Number.POSITIVE_INFINITY : Date.now(),
			);
			return provider;
		},
		ofNewMachine: (slug) => ask(() => newMachineOnEc2(slug)),
	};
}

/**
 * The account's Freestyle machines, routed per machine to the EC2 workspace
 * hosts for chats placed there. Without EC2 hosts and a signing key
 * configured this is the Freestyle object itself, untouched. Placement
 * (YTIMESY_EC2_WORKSPACES) only decides where new machines go; a chat already
 * on EC2 is served whenever the hosts are configured.
 */
export function withEc2Workspaces(
	freestyle: WorkspaceMachines,
	options: {
		readonly env?: Ec2Settings;
		/** Runs a lookup in a database scope, for callers outside one. */
		readonly withDatabase?: <T>(query: () => Promise<T>) => Promise<T>;
	} = {},
): WorkspaceMachines {
	const config = ec2WorkspaceHostConfig(
		options.env ?? process.env,
		options.withDatabase,
	);
	if (!config) return freestyle;
	return providerDispatchingWorkspaceMachines({
		freestyle,
		ec2: createEc2WorkspaceMachines(config),
		lookup: databaseMachineProviderLookup(options.withDatabase),
	});
}
