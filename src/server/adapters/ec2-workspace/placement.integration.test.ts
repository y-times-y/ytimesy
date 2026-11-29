import { generateKeyPairSync } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
	decideNewMachinePlacement,
	type PlacementReads,
	placeNewSessionMachine,
} from "#/server/services/workspace-placement";
import { createEc2WorkspaceMachines } from "./client";
import {
	type FakeWorkspaceHost,
	startFakeWorkspaceHost,
} from "./fake-workspace-host";

const pair = generateKeyPairSync("ed25519");
const signingKey = pair.privateKey
	.export({ format: "der", type: "pkcs8" })
	.toString("base64");
const publicKey = pair.publicKey
	.export({ format: "der", type: "spki" })
	.toString("base64");

describe("a new chat's machine placed against a workspace host v1", () => {
	let host: FakeWorkspaceHost;
	beforeAll(async () => {
		host = await startFakeWorkspaceHost({ publicKey, capacity: 16 });
	});
	afterAll(() => host.close());

	function placeAt(platformRunning: number, sessionId: string) {
		const ec2 = createEc2WorkspaceMachines({
			hosts: [host.url],
			signingKey,
		});
		const now = new Date();
		const reads: PlacementReads = {
			running: async () => ({ at: now, platformRunning, runningByUser: {} }),
			storage: async () => ({ at: now, fraction: 0.4 }),
			ec2RunningOfUser: async () => 0,
			ec2SlotHoursToday: async () => 0,
			ec2HostHealth: ec2.health,
		};
		const saved: Array<[string, string]> = [];
		const placed = placeNewSessionMachine(
			{ id: sessionId, userId: "user", projectId: "project" },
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
						reads,
						now,
					}),
				ec2,
				checkout: async () => ({
					url: "https://github.com/acme/app.git",
					ref: "ytimesy/new-chat",
					token: "ghs_short_lived",
				}),
				saveEc2Machine: async (id, ref) => {
					saved.push([id, ref]);
				},
				log: () => {},
			},
		);
		return { placed, saved };
	}

	it("lands on EC2 at 36 Freestyle machines, cloning the repository and branch", async () => {
		const sessionId = "aaaaaaaa-bbbb-cccc-dddd-000000000036";
		const { placed, saved } = placeAt(36, sessionId);
		expect(await placed).toEqual({
			providerRef: "ytimesy-ag-aaaaaaaabbbbcccc",
		});
		expect(host.workspaces.has("ytimesy-ag-aaaaaaaabbbbcccc")).toBe(true);
		expect(host.created.at(-1)).toMatchObject({
			id: "ytimesy-ag-aaaaaaaabbbbcccc",
			checkout: {
				url: "https://github.com/acme/app.git",
				ref: "ytimesy/new-chat",
				token: "ghs_short_lived",
			},
		});
		expect(saved).toEqual([[sessionId, "ytimesy-ag-aaaaaaaabbbbcccc"]]);
	});

	it("lands on Freestyle at 10: nothing is made on the host", async () => {
		const before = host.created.length;
		const { placed, saved } = placeAt(
			10,
			"bbbbbbbb-bbbb-cccc-dddd-000000000010",
		);
		expect(await placed).toBeNull();
		expect(host.created.length).toBe(before);
		expect(saved).toEqual([]);
	});
});
