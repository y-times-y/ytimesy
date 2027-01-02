import { generateKeyPairSync } from "node:crypto";
import { Effect } from "effect";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { WorkspaceId } from "#/domain/ids";
import { ensureProjectCheckout } from "#/server/services/project-workspace";
import {
	decideNewMachinePlacement,
	placeNewSessionMachine,
} from "#/server/services/workspace-placement";
import { createEc2WorkspaceMachines } from "./client";
import {
	type FakeWorkspaceHost,
	startFakeWorkspaceHost,
} from "./fake-workspace-host";

const receive = vi.hoisted(() => vi.fn(async () => "updated"));
vi.mock("#/server/adapters/github/git-broker", () => ({
	receiveBrokeredRepository: receive,
}));

const pair = generateKeyPairSync("ed25519");
const signingKey = pair.privateKey
	.export({ format: "der", type: "pkcs8" })
	.toString("base64");
const publicKey = pair.publicKey
	.export({ format: "der", type: "spki" })
	.toString("base64");

let host: FakeWorkspaceHost;
/** Answers as the real host would once it cloned `checkout.ref` into /workspace at create. */
function hostMadeCheckout(workspace: string, command: string) {
	const made = host.created.find((body) => body.id === workspace);
	const checkout = made?.checkout as { ref?: string } | undefined;
	if (!checkout?.ref || !command.includes("DEST='/workspace'")) return;
	return {
		stdout: `present\n/workspace\nbranch:${checkout.ref}\ncwd:\n`,
		stderr: "",
		exitCode: 0,
	};
}
beforeAll(async () => {
	host = await startFakeWorkspaceHost({
		publicKey,
		answerExec: hostMadeCheckout,
	});
});
afterAll(() => host.close());

it("a chat placed on EC2 works in the host's /workspace checkout, cloned once", async () => {
	const ec2 = createEc2WorkspaceMachines({ hosts: [host.url], signingKey });
	const placed = await placeNewSessionMachine(
		{
			id: "cccccccc-bbbb-cccc-dddd-000000000001",
			userId: "user",
			projectId: "project",
		},
		{
			decide: (userId) =>
				decideNewMachinePlacement({
					userId,
					ec2: {
						enabled: true,
						userAllowed: true,
						hostHourlyUsd: 0.32,
						slotsPerHost: 16,
					},
					reads: {
						running: async () => ({
							at: new Date(),
							platformRunning: 36,
							runningByUser: {},
						}),
						storage: async () => ({ at: new Date(), fraction: 0.4 }),
						ec2RunningOfUser: async () => 0,
						ec2SlotHoursToday: async () => 0,
						ec2HostHealth: ec2.health,
					},
				}),
			ec2,
			checkout: async () => ({
				url: "https://github.com/acme/app.git",
				ref: "ytimesy/new-chat",
				token: "ghs_short_lived",
			}),
			saveEc2Machine: async () => {},
			log: () => {},
		},
	);
	const vm = placed?.providerRef as WorkspaceId;
	expect(vm).toBe("ytimesy-ag-ccccccccbbbbcccc");

	const directory = await Effect.runPromise(
		ensureProjectCheckout(
			ec2,
			vm,
			{
				owner: "acme",
				name: "app",
				folder: "app",
				fullName: "acme/app",
				branch: "main",
				workingBranch: "ytimesy/new-chat",
				installationId: "1",
				preserveCurrentBranch: true,
			},
			"ec2",
		),
	);

	expect(directory).toBe("/workspace");
	const commands = host.executed
		.filter((call) => call.workspace === vm)
		.map((call) => call.command);
	expect(commands).toHaveLength(1);
	expect(commands.join("\n")).not.toContain("$HOME");
	expect(receive).not.toHaveBeenCalled();
	// turn-commit and the next turn read the repository's path from this note.
	expect(
		Buffer.from(
			host.workspaces.get(vm)?.files.get("/tmp/ytimesy-project-cwd") ?? "",
			"base64",
		).toString(),
	).toBe("/workspace\n");
});
