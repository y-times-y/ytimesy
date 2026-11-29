import { expect, it, vi } from "vitest";
import {
	issueMachineGitGrant,
	type MachineGitHooks,
	proxyGithubGit,
} from "./github-git-proxy";

const SECRET = "s".repeat(48);
const ORIGIN = "https://proxy.example.test";
const OLD = "1".repeat(40);
const NEW = "2".repeat(40);

function pkt(line: string) {
	return `${(line.length + 4).toString(16).padStart(4, "0")}${line}`;
}

async function machinePush(input: {
	branch: string;
	hooks: Partial<MachineGitHooks>;
	answer?: string;
}) {
	const grant = await issueMachineGitGrant(SECRET, {
		userId: "u1",
		sessionId: "00000000-0000-4000-8000-0000000000aa",
		projectId: "00000000-0000-4000-8000-000000000001",
		owner: "you",
		name: "web",
		installationId: 1,
		access: "write",
	});
	const sent: string[] = [];
	const upstream = vi.fn(async (_url: string, init: RequestInit) => {
		sent.push(new Headers(init.headers).get("authorization") ?? "");
		await new Response(init.body as BodyInit).arrayBuffer();
		return new Response(input.answer ?? "0000", { status: 200 });
	}) as unknown as typeof fetch;
	const hooks: MachineGitHooks = {
		authorize: async () => ({ token: "contents-token", defaultBranch: "main" }),
		defaultBranchPush: async () => false,
		...input.hooks,
	};
	const response = await proxyGithubGit(
		new Request(`${ORIGIN}/git/you/web.git/git-receive-pack`, {
			method: "POST",
			headers: {
				...grant,
				"content-type": "application/x-git-receive-pack-request",
			},
			body: `${pkt(`${OLD} ${NEW} refs/heads/${input.branch}\0report-status side-band-64k\n`)}0000PACK`,
			duplex: "half",
		} as RequestInit),
		SECRET,
		async () => null,
		upstream,
		async () => true,
		hooks,
	);
	return {
		status: response.status,
		text: await response.text(),
		tokens: sent.map((header) =>
			atob(header.replace(/^Basic /, "")).replace("x-access-token:", ""),
		),
	};
}

it("pushes an ordinary branch with the contents token", async () => {
	const workflowToken = vi.fn(async () => null);
	const pushed = await machinePush({
		branch: "feature",
		hooks: { workflowToken },
	});
	expect(pushed.tokens).toEqual(["contents-token"]);
	expect(workflowToken).toHaveBeenCalledWith(
		expect.objectContaining({ kind: "machine" }),
		"feature",
		"main",
	);
});

it("uses the workflow token when the hook grants one for a branch push", async () => {
	const pushed = await machinePush({
		branch: "feature",
		hooks: { workflowToken: async () => "workflow-token" },
	});
	expect(pushed.tokens).toEqual(["workflow-token"]);
});

it("never asks for the workflow token for a default-branch push", async () => {
	const workflowToken = vi.fn(async () => "workflow-token");
	const pushed = await machinePush({
		branch: "main",
		hooks: { workflowToken, defaultBranchPush: async () => true },
	});
	expect(workflowToken).not.toHaveBeenCalled();
	expect(pushed.tokens).toEqual(["contents-token"]);
});

it("records GitHub's workflow refusal and passes GitHub's answer through unchanged", async () => {
	const answer = `${pkt("\u0001000eunpack ok\n")}${pkt("\u0001ng refs/heads/feature refusing to allow a GitHub App to create or update workflow `.github/workflows/x.yml` without `workflows` permission\n")}0000`;
	const workflowRefused = vi.fn(async () => {});
	const pushed = await machinePush({
		branch: "feature",
		hooks: { workflowToken: async () => null, workflowRefused },
		answer,
	});
	expect(pushed.text).toBe(answer);
	expect(workflowRefused).toHaveBeenCalledWith(
		expect.objectContaining({ kind: "machine" }),
		"feature",
	);
});
