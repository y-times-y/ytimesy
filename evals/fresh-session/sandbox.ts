import { mkdir, realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { resolve } from "node:path";
import {
	localShell,
	localWorkspaceMachines,
} from "../../src/server/jobs/local-workspace-machines";
import type { WorkspaceMachines } from "../../src/server/services/workspace-machines";

/**
 * The agent's commands on this Mac, kept to one throwaway folder: no network,
 * no reading of the person's home or of other runs (graders and the other
 * arm's session live there), no writing outside the run and the harness's own
 * /tmp files. The command runner needs ps, which macOS never starts inside a
 * sandbox, so that one program runs outside it. HOME is inside the run, so saved histories never reach ~/.ytimesy.
 */
export async function sandboxedMachines(input: {
	home: string;
	/** Every run lives under here; only `home` is readable. */
	runsRoot: string;
}): Promise<WorkspaceMachines> {
	const shell = localShell();
	if (process.platform !== "darwin" || !shell)
		throw new Error("The fresh-session runner needs macOS (sandbox-exec).");
	const home = await realpath(input.home);
	const runs = await realpath(input.runsRoot);
	const temporary = `${home}/.tmp`;
	await mkdir(temporary, { recursive: true });
	// getcwd reads every folder above the project (their names only, not their files).
	const above = home
		.split("/")
		.slice(1, -1)
		.map((_, index, parts) => `/${parts.slice(0, index + 1).join("/")}`);
	const profile = `(version 1)
(allow default)
(deny network*)
(deny file-read* (subpath "${homedir()}") (subpath "${runs}"))
(deny file-write*)
(allow file-read* file-write* (subpath "${home}"))
(allow file-write* (regex #"^/private/tmp/ytimesy") (regex #"/T/xcrun_db") (subpath "/dev"))
(allow file-read-metadata (subpath "${runs}") (subpath "${homedir()}"))
(allow file-read* ${above.map((path) => `(literal "${path}")`).join(" ")})
(allow process-exec (with no-sandbox) (literal "/bin/ps"))`;
	const machines = localWorkspaceMachines({
		shell: {
			// Started from the run's folder: the runner's own is not readable in there.
			file: "/bin/bash",
			args: (command) => [
				"-c",
				'cd "$0" && exec /usr/bin/sandbox-exec -p "$@"',
				home,
				profile,
				shell.file,
				...shell.args(command),
			],
			nativePath: shell.nativePath,
		},
		env: {
			PATH: "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin",
			HOME: home,
			TMPDIR: temporary,
			LANG: "en_US.UTF-8",
			USER: "dev",
			YTIMESY_FORCE_TMUX_SHIM: "1",
		},
	});
	const inside = (file: string) => {
		const path = resolve(file);
		if (
			!path.startsWith(`${home}/`) &&
			!/^\/(private\/)?tmp\/ytimesy/.test(path)
		)
			throw new Error(`${file} is outside this workspace.`);
	};
	return {
		...machines,
		readTextFile: async (vm, file) => {
			if (file.startsWith("/")) inside(file);
			return machines.readTextFile(vm, file);
		},
		readFile: async (vm, file) => {
			inside(file);
			return (await machines.readFile?.(vm, file)) ?? null;
		},
		writeTextFile: async (vm, file, contents) => {
			inside(file);
			return machines.writeTextFile(vm, file, contents);
		},
	};
}
