import { Effect, Exit } from "effect";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FETCHED_CHECKOUT_FAILED_MESSAGE } from "#/domain/git-branch-switch";
import type { WorkspaceId } from "#/domain/ids";
import type { ProjectCheckout } from "#/domain/project-checkout";
import { isWorkspaceDiskFull } from "#/domain/workspace-disk";
import { ensureProjectCheckout } from "./project-workspace";
import type { WorkspaceMachines } from "./workspace-machines";

const transfer = vi.hoisted(() => ({ failing: false }));
const receive = vi.hoisted(() => vi.fn());
vi.mock("#/server/adapters/github/git-broker", () => ({
	receiveBrokeredRepository: async (...args: unknown[]) => {
		receive(...args);
		if (transfer.failing) throw new Error("GitHub transfer failed.");
		return "updated";
	},
}));

const checkout: ProjectCheckout = {
	owner: "acme",
	name: "app",
	fullName: "acme/app",
	branch: "main",
	workingBranch: "ytimesy/new-chat-1",
	installationId: "1",
	preserveCurrentBranch: true,
};
/**
 * A reused template checkout whose current branch is `current`, its path
 * note holding `note`.
 */
function machines(current: string, note = "/home/ubuntu/app") {
	return {
		exec: vi.fn(async (_vm: unknown, command: string) => ({
			exitCode: 0,
			stdout: command.includes("echo present")
				? `present\n/home/ubuntu/app\nbranch:${current}\ncwd:${note}\n`
				: `${current}\n`,
			stderr: "",
		})),
		writeTextFile: vi.fn(async () => undefined),
	} as unknown as WorkspaceMachines;
}
const run = (host: WorkspaceMachines, planned: ProjectCheckout) =>
	Effect.runPromise(
		ensureProjectCheckout(host, "vm" as WorkspaceId, planned, undefined, 1),
	);

beforeEach(() => {
	receive.mockReset();
	transfer.failing = false;
});

it("reuses a checkout in one guest command, writing the path note only when it names another directory", async () => {
	const same = machines(checkout.workingBranch);
	await expect(run(same, checkout)).resolves.toBe("/home/ubuntu/app");
	expect(same.exec).toHaveBeenCalledTimes(1);
	expect(same.writeTextFile).not.toHaveBeenCalled();
	const stale = machines(checkout.workingBranch, "/home/ubuntu/api");
	await expect(run(stale, checkout)).resolves.toBe("/home/ubuntu/app");
	expect(stale.exec).toHaveBeenCalledTimes(1);
	expect(stale.writeTextFile).toHaveBeenCalledWith(
		"vm",
		"/tmp/ytimesy-project-cwd",
		"/home/ubuntu/app\n",
	);
	// An answer without the branch (an older guest script) asks for it apart.
	const legacy = {
		exec: vi.fn(async (_vm: unknown, command: string) => ({
			exitCode: 0,
			stdout: command.includes("echo present")
				? "present\n/home/ubuntu/app\n"
				: `${checkout.workingBranch}\n`,
			stderr: "",
		})),
		writeTextFile: vi.fn(async () => undefined),
	} as unknown as WorkspaceMachines;
	await run(legacy, checkout);
	expect(legacy.exec).toHaveBeenCalledTimes(2);
	expect(legacy.writeTextFile).toHaveBeenCalledTimes(1);
	expect(receive).not.toHaveBeenCalled();
});

it("fetches a pinned revision even when the checkout is already on its branch", async () => {
	const pinned = { ...checkout, pinnedRevision: "b".repeat(40) };
	await run(machines(checkout.workingBranch), checkout);
	expect(receive).not.toHaveBeenCalled();
	await run(machines(checkout.workingBranch), pinned);
	expect(receive).toHaveBeenCalledWith(
		expect.anything(),
		expect.objectContaining({ pinnedRevision: pinned.pinnedRevision }),
	);
});

it("clones on a machine booted without the template and names the primary checkout as the chat's directory", async () => {
	const host = {
		exec: vi.fn(async (_vm: unknown, command: string) => ({
			exitCode: 0,
			stdout: command.includes("printf") ? "/home/ubuntu" : "",
			stderr: "",
		})),
		writeTextFile: vi.fn(async () => undefined),
	} as unknown as WorkspaceMachines;
	const primary = await run(host, {
		...checkout,
		preserveCurrentBranch: false,
		additionalRepositories: [
			{ ...checkout, name: "api", fullName: "acme/api" },
		],
	});
	expect(primary).toBe("/home/ubuntu/app");
	expect(receive).toHaveBeenCalledWith(
		expect.anything(),
		expect.objectContaining({ mode: "clone", destination: "/home/ubuntu/app" }),
	);
	const written = vi.mocked(host.writeTextFile).mock.calls as unknown[][];
	expect(written.at(-1)).toEqual([
		"vm",
		"/tmp/ytimesy-project-cwd",
		"/home/ubuntu/app\n",
	]);
});

it("fails instead of keeping a stale checkout when a pinned update fails", async () => {
	transfer.failing = true;
	const outcome = (pinnedRevision?: string) =>
		Effect.runPromiseExit(
			ensureProjectCheckout(
				machines(checkout.workingBranch),
				"vm" as WorkspaceId,
				{
					...checkout,
					preserveCurrentBranch: false,
					pinnedRevision,
				},
			),
		);
	// Unpinned, a failed fast-forward keeps the checkout as it was.
	expect(Exit.isSuccess(await outcome())).toBe(true);
	expect(Exit.isFailure(await outcome("b".repeat(40)))).toBe(true);
});

/**
 * Every guest call one checkout makes, in order: commands, file writes and
 * brokered transfers (without their host callbacks).
 */
function recordingMachines(answer: (command: string) => string) {
	const calls: unknown[] = [];
	const host = {
		exec: vi.fn(async (vm: unknown, command: string, timeout: number) => {
			calls.push(["exec", vm, command, timeout]);
			return { exitCode: 0, stdout: answer(command), stderr: "" };
		}),
		writeTextFile: vi.fn(async (vm: unknown, path: string, text: string) => {
			calls.push(["write", vm, path, text]);
		}),
	} as unknown as WorkspaceMachines;
	receive.mockImplementation((_host: unknown, input: unknown) => {
		calls.push(["receive", input]);
	});
	return { host, calls };
}

const templateCopy = (command: string) =>
	command.includes("echo present")
		? "present\n/home/ubuntu/app\nbranch:main\ncwd:/home/ubuntu/app\n"
		: "";
const bootedWithoutTemplate = (command: string) =>
	command.includes("printf '%s'") ? "/home/ubuntu" : "";

describe("a Freestyle session", () => {
	const planned = {
		...checkout,
		preserveCurrentBranch: false,
		additionalRepositories: [
			{ ...checkout, name: "api", fullName: "acme/api" },
		],
	};
	it.each([
		["reusing its template's checkout", templateCopy],
		["cloning on a machine without the template", bootedWithoutTemplate],
	])("sends the same guest calls as before when %s", async (_name, answer) => {
		const unnamed = recordingMachines(answer);
		await Effect.runPromise(
			ensureProjectCheckout(unnamed.host, "vm" as WorkspaceId, planned),
		);
		const named = recordingMachines(answer);
		await Effect.runPromise(
			ensureProjectCheckout(
				named.host,
				"vm" as WorkspaceId,
				planned,
				"freestyle",
			),
		);
		expect(named.calls).toEqual(unnamed.calls);
		expect(unnamed.calls).toMatchSnapshot();
	});
});

describe("an EC2 session", () => {
	/** The host cloned the base branch into /workspace when it made the workspace. */
	const hostCheckout = (command: string) =>
		command.includes("DEST='/workspace'") && command.includes("echo present")
			? "present\n/workspace\nbranch:main\ncwd:\n"
			: "";
	const sent = (calls: unknown[]) =>
		calls.flatMap((call) =>
			Array.isArray(call) && call[0] === "exec" ? [String(call[2])] : [],
		);

	it("works in /workspace, the host's checkout, and never clones it again", async () => {
		const { host, calls } = recordingMachines(hostCheckout);
		const directory = await Effect.runPromise(
			ensureProjectCheckout(
				host,
				"vm" as WorkspaceId,
				{ ...checkout, preserveCurrentBranch: false },
				"ec2",
			),
		);
		expect(directory).toBe("/workspace");
		const commands = sent(calls);
		expect(commands).toHaveLength(1);
		expect(commands[0]).toContain("DEST='/workspace'");
		expect(commands.join("\n")).not.toContain("$HOME");
		// The chat's own branch starts in that checkout: a switch, not a clone.
		expect(receive).toHaveBeenCalledTimes(1);
		expect(receive).toHaveBeenCalledWith(
			expect.anything(),
			expect.objectContaining({ destination: "/workspace", mode: "switch" }),
		);
		expect(host.writeTextFile).toHaveBeenCalledWith(
			"vm",
			"/tmp/ytimesy-project-cwd",
			"/workspace\n",
		);
	});

	it("fetches nothing when the host already checked out the chat's branch", async () => {
		const { host } = recordingMachines(hostCheckout);
		await expect(
			Effect.runPromise(
				ensureProjectCheckout(
					host,
					"vm" as WorkspaceId,
					{ ...checkout, workingBranch: "main" },
					"ec2",
				),
			),
		).resolves.toBe("/workspace");
		expect(receive).not.toHaveBeenCalled();
	});

	it("fails clearly, without a clone into $HOME, when the host made no checkout", async () => {
		const { host, calls } = recordingMachines(() => "");
		await expect(
			Effect.runPromise(
				ensureProjectCheckout(host, "vm" as WorkspaceId, checkout, "ec2"),
			),
		).rejects.toThrow("/workspace");
		expect(receive).not.toHaveBeenCalled();
		expect(sent(calls)).toHaveLength(1);
	});
});

const DIRTY_SWITCH =
	"Commit or stash this chat's uncommitted changes before switching branches.";

it("keeps a checkout's own branch when switching would overwrite its uncommitted work", async () => {
	vi.spyOn(console, "warn").mockImplementation(() => {});
	const failing = { ...checkout, preserveCurrentBranch: true };
	receive.mockImplementation(() => {
		throw new Error(DIRTY_SWITCH);
	});
	// The checkout is on another branch than the one on record: a switch is tried.
	await expect(run(machines("fix/other"), failing)).resolves.toBe(
		"/home/ubuntu/app",
	);
	expect(receive).toHaveBeenCalledWith(
		expect.anything(),
		expect.objectContaining({ mode: "switch" }),
	);
});

it("still fails a pinned revision, or any other switch failure", async () => {
	vi.spyOn(console, "warn").mockImplementation(() => {});
	receive.mockImplementation(() => {
		throw new Error(DIRTY_SWITCH);
	});
	await expect(
		run(machines("fix/other"), {
			...checkout,
			pinnedRevision: "c".repeat(40),
		}),
	).rejects.toThrow("uncommitted changes");
	receive.mockReset();
	receive.mockImplementation(() => {
		throw new Error("GitHub transfer failed.");
	});
	await expect(run(machines("fix/other"), checkout)).rejects.toThrow(
		"GitHub transfer failed",
	);
});

describe("two messages preparing the same new machine", () => {
	const pinned = { ...checkout, pinnedRevision: "d".repeat(40) };
	it.each([DIRTY_SWITCH, FETCHED_CHECKOUT_FAILED_MESSAGE])(
		"waits for the other one instead of failing: %s",
		async (message) => {
			receive.mockImplementationOnce(() => {
				throw new Error(message);
			});
			await expect(run(machines("main"), pinned)).resolves.toBe(
				"/home/ubuntu/app",
			);
			expect(receive).toHaveBeenCalledTimes(2);
		},
	);
	it("looks again when the other one held the checkout's git settings", async () => {
		// Both write the author into the same .git/config; git refuses the second.
		const machine = machines("fix/other") as unknown as {
			exec: (...args: unknown[]) => Promise<unknown>;
		};
		const exec = machine.exec;
		let refused = 0;
		machine.exec = async (...args) =>
			refused++ === 0
				? { exitCode: 255, stdout: "", stderr: "could not lock config file" }
				: exec(...args);
		await expect(run(machine as never, checkout)).resolves.toBe(
			"/home/ubuntu/app",
		);
	});
	it("does not try again when GitHub refused, or for good", async () => {
		receive.mockImplementation(() => {
			throw new Error("GitHub transfer failed.");
		});
		await expect(run(machines("main"), pinned)).rejects.toThrow("transfer");
		expect(receive).toHaveBeenCalledTimes(1);
		receive.mockReset();
		receive.mockImplementation(() => {
			throw new Error(DIRTY_SWITCH);
		});
		await expect(run(machines("main"), pinned)).rejects.toThrow("uncommitted");
		expect(receive).toHaveBeenCalledTimes(5);
	});
});

it("says that the disk is full when the look at the checkout cannot write", async () => {
	const full = {
		exec: vi.fn(async () => ({
			exitCode: 1,
			stdout: "",
			stderr: "sh: 7: printf: I/O error: No space left on device",
		})),
	} as unknown as WorkspaceMachines;
	await expect(run(full, checkout)).rejects.toSatisfy(isWorkspaceDiskFull);
	expect(full.exec).toHaveBeenCalledTimes(1);
});
