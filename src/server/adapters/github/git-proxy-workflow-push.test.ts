import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { pushProxiedRepository } from "./git-proxy-transfer";

beforeEach(() => {
	vi.stubEnv("YTIMESY_GIT_PROXY_URL", "https://proxy.example.test/");
	vi.stubEnv("YTIMESY_GIT_PROXY_SECRET", "p".repeat(48));
});
afterEach(() => vi.unstubAllEnvs());

const repository = {
	owner: "o",
	name: "r",
	installationId: 1,
	userId: "00000000-0000-4000-8000-000000000001",
	projectId: "00000000-0000-4000-8000-000000000002",
	sessionId: "00000000-0000-4000-8000-0000000000aa",
	directory: "/home/ubuntu/r",
	branch: "ytimesy/chat",
};

/** A guest whose prepare step reports `workflowPaths` changed workflow files; records the grant it was given. */
function host(workflowPaths: string) {
	const commands: string[] = [];
	const grants: Record<string, unknown>[] = [];
	return {
		commands,
		grants,
		exec: async (command: string) => {
			commands.push(command);
			return command.includes("mktemp")
				? {
						exitCode: 0,
						stdout: `/tmp/ytimesy-git-proxy-abc\n${workflowPaths}`,
						stderr: "",
					}
				: { exitCode: 0, stdout: "", stderr: "" };
		},
		writeTextFile: async (_path: string, config: string) => {
			for (const [, quoted] of config.matchAll(/extraHeader = (".*")/g)) {
				const header = JSON.parse(quoted) as string;
				if (header.startsWith("x-ytimesy-git-grant: "))
					grants.push(JSON.parse(header.slice("x-ytimesy-git-grant: ".length)));
			}
		},
	};
}

it("marks the grant of a branch push whose diff touches .github/workflows, counted on the guest first", async () => {
	const guest = host("1\n");
	await pushProxiedRepository(guest as never, repository as never);
	expect(guest.commands[0]).toContain("refs/ytimesy/base");
	expect(guest.commands[0]).toContain(".github/workflows/");
	expect(guest.grants[0]).toMatchObject({
		branch: "ytimesy/chat",
		workflowPaths: 1,
		sessionId: repository.sessionId,
	});
});

it("leaves an ordinary push's grant as it was", async () => {
	const guest = host("0\n");
	await pushProxiedRepository(guest as never, repository as never);
	expect(guest.grants[0]).not.toHaveProperty("workflowPaths");
	expect(guest.grants[0]).not.toHaveProperty("sessionId");
});

it("never marks an approved default-branch push (an exact commit), and does not count it", async () => {
	const guest = host("3\n");
	await pushProxiedRepository(
		guest as never,
		{ ...repository, branch: "main", commit: "a".repeat(40) } as never,
	);
	expect(guest.commands[0]).not.toContain(".github/workflows/");
	expect(guest.grants[0]).not.toHaveProperty("workflowPaths");
});
