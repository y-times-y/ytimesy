import type { Freestyle } from "freestyle";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { admitVmCreate, forgetRecentAdmission } from "./usage-admission";
import { createFreestyleWorkspaceMachines } from "./workspace-machines";

const provider = vi.hoisted(() => ({
	remove: vi.fn(),
	exec: vi.fn(),
	updates: [] as string[],
}));
const mocks = vi.hoisted(() => ({ query: vi.fn(), release: vi.fn() }));
vi.mock("../database", () => ({
	database: () => ({ connect: async () => mocks, query: mocks.query }),
}));
vi.mock("../infrastructure-usage", () => ({
	reserveInfrastructureUsage: async (input: { amountMicroUsd: number }) =>
		input.amountMicroUsd,
	settleInfrastructureUsage: vi.fn(),
}));
vi.mock("../user-action-rate", () => ({
	consumeUserAction: vi.fn(),
	refundUserAction: vi.fn(),
}));
vi.mock("../product-settings", () => ({
	loadToolsSnapshotSetting: async () => undefined,
}));
vi.mock("freestyle", async (importOriginal) => {
	const actual = await importOriginal<typeof import("freestyle")>();
	const vm = {
		id: "vm-copy",
		data: async () => ({
			state: "running",
			resources: { cpu: 2, memory: 4096, storage: 16384 },
			metadata: {},
			idleTimeoutSeconds: 60,
			autoDeleteSeconds: 7_776_000,
		}),
		resize: vi.fn(async () => undefined),
		update: vi.fn(),
		delete: provider.remove,
		exec: provider.exec,
	};
	return {
		...actual,
		Freestyle: class {
			vms = {
				list: async () => ({ vms: [] }),
				ref: () => vm,
				create: async () => ({ vm, vmId: "vm-copy" }),
			};
		},
	};
});

beforeEach(() => {
	vi.stubEnv("YTIMESY_INFRASTRUCTURE_ADMISSION", "false");
	forgetRecentAdmission();
	provider.updates = [];
	provider.remove.mockReset().mockResolvedValue(undefined);
	provider.exec.mockReset();
	mocks.query
		.mockReset()
		.mockImplementation(async (sql: string, args?: unknown[]) => {
			if (sql.includes("insert into infrastructure_vm_lease"))
				return { rows: [{ holder: "h" }] };
			if (sql.includes("array_agg(user_id)"))
				return {
					rows: [
						{ owners: ["owner"], retention_phase: null, retention_vm_id: null },
					],
				};
			if (sql.startsWith("insert into infrastructure_vm_admission"))
				return { rows: [{ slug: "copy" }] };
			if (sql.startsWith("update infrastructure_vm_admission set vm_id"))
				provider.updates.push(String(args?.[1]));
			return { rows: [] };
		});
});
afterEach(() => vi.unstubAllEnvs());

it("deletes a new copy whose guest never answers, so a failed turn leaves no orphan machine", async () => {
	provider.exec.mockRejectedValue(new Error("guest refused"));
	await expect(
		createFreestyleWorkspaceMachines("test").provisionSession(
			"test-copy",
			"sh-template",
		),
	).rejects.toBeTruthy();
	expect(provider.remove).toHaveBeenCalled();
});

it("records the new machine's id as soon as it exists, before the create finishes", async () => {
	vi.stubEnv("YTIMESY_INFRASTRUCTURE_ADMISSION", "true");
	const client = {
		vms: {
			snapshots: {
				get: async () => ({ sourceVmId: "vm-template", public: false }),
			},
			ref: () => ({
				data: async () => ({
					resources: { cpu: 2, memory: 4096, storage: 16384 },
				}),
			}),
		},
	} as unknown as Freestyle;
	await expect(
		admitVmCreate(client, "copy", "sh-template", async (_cap, record) => {
			await record?.("vm-early");
			throw new Error("guest refused");
		}),
	).rejects.toThrow("guest refused");
	expect(provider.updates).toEqual(["vm-early"]);
});

const CHAT_SLUG = "ytimesy-ag-1111111122223333";
const chatExists = (present: boolean | undefined) => {
	const previous = mocks.query.getMockImplementation();
	mocks.query.mockImplementation(async (sql: string, args?: unknown[]) => {
		if (sql.includes("chatOfSlugIsGone"))
			return { rows: present === undefined ? [] : [{ present }] };
		return previous ? previous(sql, args) : { rows: [] };
	});
};

it("deletes a new copy whose chat was deleted while the copy was being made", async () => {
	chatExists(false);
	await expect(
		createFreestyleWorkspaceMachines("test").provisionSession(
			CHAT_SLUG,
			"sh-template",
		),
	).rejects.toThrow(/deleted while its machine was being made/);
	expect(provider.remove).toHaveBeenCalled();
});

it("keeps a new copy whose chat still exists, or whose chat cannot be read", async () => {
	chatExists(true);
	await createFreestyleWorkspaceMachines("test").provisionSession(
		CHAT_SLUG,
		"sh-template",
	);
	chatExists(undefined);
	await createFreestyleWorkspaceMachines("test").provisionSession(
		CHAT_SLUG,
		"sh-template",
	);
	expect(provider.remove).not.toHaveBeenCalled();
});
