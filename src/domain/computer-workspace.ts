/**
 * A local chat's workspace id names a folder on the user's computer
 * (docs/local-execution.md): `local-dir:<absolute path>`. Such an id is
 * recorded on the chat (a helper's fork, its provider ref) but only the
 * computer can act on it; the cloud never does.
 */
export const COMPUTER_WORKSPACE_PREFIX = "local-dir:";

export function isComputerWorkspace(id: unknown): id is string {
	return typeof id === "string" && id.startsWith(COMPUTER_WORKSPACE_PREFIX);
}

export class ComputerWorkspaceUnreachable extends Error {
	constructor() {
		super(
			"This workspace is a folder on the user's computer: only it can work there.",
		);
		this.name = "ComputerWorkspaceUnreachable";
	}
}

/**
 * The cloud's machines, refusing a computer's workspace: deleting one is a
 * no-op (the computer cleans its own worktrees), any other operation fails,
 * so no cloud path (archive, a sweep, a resume) ever sends a computer's
 * folder to the VM provider.
 */
export function withoutComputerWorkspaces<T extends object>(machines: T): T {
	return new Proxy(machines, {
		get(target, key, receiver) {
			const value = Reflect.get(target, key, receiver);
			if (typeof value !== "function") return value;
			return (...args: unknown[]) => {
				if (args.some(isComputerWorkspace))
					return key === "destroy"
						? Promise.resolve(undefined)
						: Promise.reject(new ComputerWorkspaceUnreachable());
				return value.apply(target, args);
			};
		},
	});
}
