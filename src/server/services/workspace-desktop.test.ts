import { Effect } from "effect";
import { describe, expect, it, vi } from "vitest";
import { WorkspaceId } from "#/domain/ids";
import { DESKTOP_VIEWER_CREDENTIAL_PATH } from "#/server/adapters/freestyle/start-desktop";
import {
	desktopViewerCredential,
	desktopViewerCredentialDigest,
} from "./vm-edge-keys";
import {
	desktopFromRunningGuest,
	ensureDesktopProcesses,
	readWorkspaceDesktop,
	resolveDesktopRemote,
	resumeSessionMachine,
} from "./workspace-desktop.ts";
import type { WorkspaceMachines } from "./workspace-machines";

vi.mock("#/server/adapters/workspaces", () => ({
	readyWorkspaceForOwner: async () => ({ providerRef: "vm-template" }),
}));
vi.mock("./agent-session-machine", () => ({
	peekAgentSessionMachine: async () => ({
		providerRef: "vm-session",
		// A chat belongs to its project: the desktop guard refuses one that does not.
		session: { id: "s", projectId: "p" },
	}),
	bindAgentSessionMachine: async () => ({}),
}));

vi.mock("../adapters/prepared-checkout", () => ({
	readPreparedCheckoutDirectory: async () => "/home/ubuntu/it's-app",
}));

vi.stubEnv("BETTER_AUTH_SECRET", "test-root-secret-that-is-long-enough-000");

describe("ensureDesktopProcesses", () => {
	it("reuses the resumed desktop without reinstalling or restarting its dock", async () => {
		const machines = {
			exec: vi.fn().mockResolvedValue({
				exitCode: 0,
				stdout: "YTIMESY_DESKTOP_UP",
				stderr: "",
			}),
			writeTextFile: vi.fn(),
		};
		await ensureDesktopProcesses(machines, "vm-ready");
		expect(machines.exec).toHaveBeenCalledTimes(1);
		expect(machines.writeTextFile).not.toHaveBeenCalled();
	});
	it("still provisions desktop processes when the probe is down", async () => {
		const machines = {
			exec: vi
				.fn()
				.mockResolvedValueOnce({
					exitCode: 0,
					stdout: "YTIMESY_DESKTOP_DOWN",
					stderr: "",
				})
				.mockResolvedValueOnce({
					exitCode: 0,
					stdout: "YTIMESY_DESKTOP_PRIVATE_READY\n",
					stderr: "",
				})
				.mockResolvedValueOnce({ exitCode: 0, stdout: "started", stderr: "" }),
			writeTextFile: vi.fn().mockResolvedValue(undefined),
		};
		await ensureDesktopProcesses(machines, "vm-cold");
		expect(machines.exec).toHaveBeenCalledTimes(3);
		expect(machines.exec.mock.calls[1]?.[1]).toContain(
			'install -d -o "$(id -un)" -m 0700',
		);
		expect(machines.exec.mock.calls[0]?.[1]).toContain(
			desktopViewerCredentialDigest("vm-cold"),
		);
		expect(machines.writeTextFile).toHaveBeenCalledTimes(3);
		expect(machines.writeTextFile).toHaveBeenCalledWith(
			"vm-cold",
			DESKTOP_VIEWER_CREDENTIAL_PATH,
			desktopViewerCredential("vm-cold"),
		);
	});

	it("never writes the viewer credential when its private directory is not secured", async () => {
		const machines = {
			exec: vi
				.fn()
				.mockResolvedValueOnce({
					exitCode: 0,
					stdout: "YTIMESY_DESKTOP_DOWN",
					stderr: "",
				})
				.mockResolvedValueOnce({
					exitCode: 1,
					stdout: "",
					stderr:
						"ytimesy: /tmp/ytimesy-desktop-private is not this user's private directory; refusing the desktop credential",
				}),
			writeTextFile: vi.fn().mockResolvedValue(undefined),
		};
		await expect(ensureDesktopProcesses(machines, "vm-cold")).rejects.toThrow(
			"private directory could not be secured",
		);
		expect(machines.writeTextFile).not.toHaveBeenCalledWith(
			"vm-cold",
			DESKTOP_VIEWER_CREDENTIAL_PATH,
			expect.anything(),
		);
		expect(DESKTOP_VIEWER_CREDENTIAL_PATH).toBe(
			"/tmp/ytimesy-desktop-private/viewer.auth",
		);
	});
});

describe("desktopFromRunningGuest", () => {
	it("does not start a paused VM to probe Desktop", async () => {
		const commands: string[] = [];
		const desktop = await desktopFromRunningGuest(
			{
				isRunning: async () => false,
				exec: async (_id, command) => {
					commands.push(command);
					return { exitCode: 0, stdout: "YTIMESY_DESKTOP_UP", stderr: "" };
				},
			},
			"vm-paused",
		);
		expect(desktop).toBeNull();
		expect(commands).toEqual([]);
	});

	it("returns a running desktop only when the guest is already up", async () => {
		const desktop = await desktopFromRunningGuest(
			{
				isRunning: async (id) => id === WorkspaceId("vm-live"),
				exec: async () => ({
					exitCode: 0,
					stdout: "YTIMESY_DESKTOP_UP",
					stderr: "",
				}),
			},
			"vm-live",
		);
		expect(desktop?.status).toBe("running");
	});
});

describe("readWorkspaceDesktop", () => {
	it("takes the viewer route down when the chat's machine is asleep", async () => {
		const withdrawHttpRoutes = vi.fn(async () => 1);
		const machines = {
			isRunning: async () => false,
			exec: vi.fn(),
			withdrawHttpRoutes,
		} as unknown as WorkspaceMachines;
		const desktop = await Effect.runPromise(
			readWorkspaceDesktop(machines, {
				userId: "u",
				projectId: "p",
				sessionId: "s",
			}),
		);
		expect(desktop.status).toBe("stopped");
		expect(withdrawHttpRoutes).toHaveBeenCalledWith("vm-session", ["desk"]);
	});

	it("keeps the route of a running machine whose desktop is still starting", async () => {
		const withdrawHttpRoutes = vi.fn(async () => 1);
		const machines = {
			isRunning: async () => true,
			exec: vi.fn(async () => ({
				exitCode: 0,
				stdout: "YTIMESY_DESKTOP_DOWN",
				stderr: "",
			})),
			withdrawHttpRoutes,
		} as unknown as WorkspaceMachines;
		await Effect.runPromise(
			readWorkspaceDesktop(machines, {
				userId: "u",
				projectId: "p",
				sessionId: "s4",
			}),
		);
		expect(withdrawHttpRoutes).not.toHaveBeenCalled();
	});

	it("wakes the chat's machine before relaying to it", async () => {
		const ensureRunning = vi.fn(async (id: string) => id);
		const remote = await resolveDesktopRemote(
			{ userId: "u", projectId: "p", sessionId: "s3" },
			{ ensureRunning } as unknown as WorkspaceMachines,
		);
		expect(ensureRunning).toHaveBeenCalledWith("vm-session");
		expect(remote?.origin).toMatch(/^https:\/\/ytimesy-desk-/);
	});

	it("relays to the chat's machine with its viewer credential", async () => {
		const remote = await resolveDesktopRemote({
			userId: "u",
			projectId: "p",
			sessionId: "s2",
		});
		expect(remote).toEqual({
			origin: expect.stringMatching(
				/^https:\/\/ytimesy-desk-[a-f0-9]{24}\.style\.dev$/,
			),
			authorization: `Basic ${Buffer.from(desktopViewerCredential("vm-session")).toString("base64")}`,
		});
	});
});

describe("resumeSessionMachine", () => {
	const scope = { userId: "u", projectId: "p", sessionId: "s" };
	const machinesWith = (exec: ReturnType<typeof vi.fn>) => ({
		ensureRunning: vi.fn(async (vm: WorkspaceId) => vm),
		exec,
	});

	it("reads a long-asleep machine's checkout once, without a git lock", async () => {
		const exec = vi.fn(async (..._args: unknown[]) => ({
			exitCode: 0,
			stdout: "",
			stderr: "",
		}));
		const machines = machinesWith(exec);
		expect(
			await Effect.runPromise(
				resumeSessionMachine(machines as never, scope, { readFiles: true }),
			),
		).toBe(true);
		expect(exec).toHaveBeenCalledTimes(1);
		const command = String(exec.mock.calls[0]?.[1]);
		expect(command).toContain("cd -- '/home/ubuntu/it'\\''s-app'");
		expect(command).toContain("GIT_OPTIONAL_LOCKS=0 git status");
	});

	it("only starts it otherwise, and a failed read never fails the wake", async () => {
		const exec = vi.fn(async () => {
			throw new Error("no answer");
		});
		const machines = machinesWith(exec);
		await Effect.runPromise(resumeSessionMachine(machines as never, scope));
		expect(exec).not.toHaveBeenCalled();
		expect(
			await Effect.runPromise(
				resumeSessionMachine(machines as never, scope, { readFiles: true }),
			),
		).toBe(true);
	});
});
