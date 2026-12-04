import { ec2TemplateName, ec2TemplateSnapshotId } from "#/domain/ec2-template";
import { WorkspaceId } from "#/domain/ids";
import type {
	RuntimeCommandResult,
	WorkspaceRuntime,
} from "../workspace-runtime";
import {
	type Ec2WorkspaceCheckout,
	type Ec2WorkspaceMachines,
	ec2WorkspaceResources,
} from "./client";

/** Every environment build workspace on a host starts with this; a chat's workspace never does. */
export const BUILD_WORKSPACE_PREFIX = "ytimesy-build-";

export type Ec2BuildMachines = Pick<
	Ec2WorkspaceMachines,
	| "createWorkspace"
	| "describe"
	| "exec"
	| "execWithEnv"
	| "writeTextFile"
	| "readTextFile"
	| "snapshotTemplate"
	| "destroy"
	| "pause"
>;

const shellQuote = (word: string) => `'${word.replaceAll("'", `'\\''`)}'`;

/** `bash -lc <script>` runs the script as is; any other argv is quoted into one command. */
function commandOf(argv: readonly string[]) {
	const [shell, flag, script] = argv;
	if (
		argv.length === 3 &&
		(shell === "bash" || shell === "sh") &&
		(flag === "-lc" || flag === "-c") &&
		script !== undefined
	)
		return script;
	return argv.map(shellQuote).join(" ");
}

/**
 * The environment build's WorkspaceRuntime on an EC2 host: one dedicated
 * workspace per build that clones the project (the host's checkout script,
 * the token on stdin only), runs the same setup steps as the Freestyle
 * build, and is kept as the project's template image. Each call refuses a
 * workspace that is not a build workspace, so no user's chat workspace can be
 * run in, snapshotted or deleted through it.
 */
export function ec2BuildRuntime(
	machines: Ec2BuildMachines,
	options: {
		readonly projectId: string;
		/** What the build workspace clones; read-only and short-lived. */
		readonly checkout: Ec2WorkspaceCheckout;
		readonly now?: () => Date;
	},
): WorkspaceRuntime {
	const now = options.now ?? (() => new Date());
	const own = (providerRef: string) => {
		if (!providerRef.startsWith(BUILD_WORKSPACE_PREFIX))
			throw new Error("Only an environment build workspace can be used here.");
		return WorkspaceId(providerRef);
	};
	return {
		async findBySlug(slug) {
			const id = own(slug);
			const found = await machines.describe(id).catch(() => null);
			return found && found.state !== "missing" ? id : null;
		},
		async provision(slug) {
			const id = own(slug);
			// A Freestyle snapshot id (options.snapshotId) means nothing here.
			return machines.createWorkspace({
				id,
				...ec2WorkspaceResources(),
				checkout: options.checkout,
			});
		},
		async recover(providerRef) {
			const id = own(providerRef);
			const found = await machines.describe(id);
			if (found.state === "missing")
				throw new Error("Workspace machine is missing.");
			return id;
		},
		async exec(
			providerRef,
			argv,
			env,
			timeoutMs,
		): Promise<RuntimeCommandResult> {
			const id = own(providerRef);
			const command = commandOf(argv);
			return Object.keys(env).length
				? machines.execWithEnv(id, command, timeoutMs, env)
				: machines.exec(id, command, timeoutMs);
		},
		async writeTextFile(providerRef, path, contents) {
			await machines.writeTextFile(own(providerRef), path, contents);
		},
		async readTextFile(providerRef, path) {
			return machines.readTextFile(own(providerRef), path);
		},
		async snapshot(providerRef) {
			const id = own(providerRef);
			const name = ec2TemplateName(options.projectId, now());
			await machines.snapshotTemplate(id, name);
			return ec2TemplateSnapshotId(name);
		},
		async pause(providerRef) {
			await machines.pause(own(providerRef));
		},
		async delete(providerRef) {
			await machines.destroy(own(providerRef));
		},
	};
}
