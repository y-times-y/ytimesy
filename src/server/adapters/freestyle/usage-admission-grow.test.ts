import { FreestyleApiError, type VmData } from "freestyle";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
	admitVmResume,
	computeHourlyMicroUsd,
	forgetRecentAdmission,
	growAdmittedVm,
} from "./usage-admission";

const mocks = vi.hoisted(() => ({
	query: vi.fn(),
	release: vi.fn(),
	reserve: vi.fn(),
}));
vi.mock("../database", () => ({
	database: () => ({ connect: async () => mocks, query: mocks.query }),
}));
vi.mock("../infrastructure-usage", () => ({
	reserveInfrastructureUsage: mocks.reserve,
	settleInfrastructureUsage: vi.fn(),
}));

const medium = { cpu: 4, memory: 8192, storage: 16384 };
const large = { cpu: 4, memory: 16384, storage: 16384 };
let row: Record<string, unknown>;
let data: VmData;
const events: string[] = [];
const vm = {
	id: "vm-1",
	data: async () => ({ ...data }),
	update: async (fields: { maxRunTotalSeconds: number }) => {
		events.push(`cap ${fields.maxRunTotalSeconds}`);
		data = { ...data, ...fields } as VmData;
		return { ...data };
	},
} as never;
const resize = async () => {
	events.push("resize");
	data = { ...data, resources: large } as VmData;
};

beforeEach(() => {
	vi.stubEnv("YTIMESY_INFRASTRUCTURE_ADMISSION", "true");
	forgetRecentAdmission();
	events.length = 0;
	// Admitted 100 s ago at 1,000 s of runtime; the provider's counter lags.
	row = {
		slug: "ytimesy-ag-1",
		vm_id: "vm-1",
		user_id: "owner",
		reservation_id: "hold-1",
		max_run_total_seconds: "1300",
		baseline_seconds: "1000",
		hourly_micro_usd: String(computeHourlyMicroUsd(medium)),
		updated_at: new Date(Date.now() - 100_000),
	};
	data = {
		id: "vm-1",
		slug: "ytimesy-ag-1",
		state: "running",
		resources: medium,
		totalRunSeconds: 1000,
		maxRunTotalSeconds: 1300,
		automaticRestart: false,
	} as unknown as VmData;
	mocks.reserve.mockReset().mockImplementation(async (input) => {
		events.push(`hold ${input.hourlyMicroUsd}`);
		return input.amountMicroUsd;
	});
	mocks.query.mockReset().mockImplementation(async (sql: string, args) => {
		if (sql.includes("insert into infrastructure_vm_lease"))
			return { rows: [{ holder: "h" }] };
		if (sql.includes("array_agg(user_id)"))
			return { rows: [{ owners: ["owner"], retention_phase: null, ...row }] };
		if (sql.startsWith("insert into infrastructure_vm_admission")) {
			row = {
				...row,
				reservation_id: args[2],
				max_run_total_seconds: String(args[3]),
				baseline_seconds: String(args[4]),
				hourly_micro_usd: String(args[5]),
				updated_at: new Date(),
			};
			return { rows: [row] };
		}
		return { rows: [] };
	});
});
afterEach(() => vi.unstubAllEnvs());

it("pays the larger rate before a running machine grows, and settles what it ran at the old one", async () => {
	await growAdmittedVm(vm, async () => large, resize);
	expect(events.map((event) => event.split(" ")[0])).toEqual([
		"hold",
		"cap",
		"resize",
	]);
	const [hold] = mocks.reserve.mock.calls[0];
	expect(hold.hourlyMicroUsd).toBe(computeHourlyMicroUsd(large));
	expect(hold.settlePrevious.id).toBe("hold-1");
	// 100 s by the clock, although the provider still says none.
	expect(hold.settlePrevious.consumedMicroUsd).toBeGreaterThanOrEqual(
		Math.floor((100 * computeHourlyMicroUsd(medium)) / 3600),
	);
	// Never less than the machine may already run.
	expect(Number(row.max_run_total_seconds)).toBeGreaterThanOrEqual(1300);
});

it("the grown machine's next operation is admitted, not refused for its new size", async () => {
	await growAdmittedVm(vm, async () => large, resize);
	await expect(admitVmResume(vm, data, 60)).resolves.toBeDefined();
});

it("a usage limit leaves the machine and its hold as they were", async () => {
	mocks.reserve.mockRejectedValue(new Error("limit"));
	const before = { ...row };
	await expect(growAdmittedVm(vm, async () => large, resize)).rejects.toThrow(
		"limit",
	);
	expect(events).toEqual([]);
	expect(row).toEqual(before);
});

it("a refused resize puts the hold back to the size the machine kept", async () => {
	const refused = new FreestyleApiError(400, {
		message: "no",
	} as never);
	await expect(
		growAdmittedVm(
			vm,
			async () => large,
			async () => {
				throw refused;
			},
		),
	).rejects.toBe(refused);
	expect(row.hourly_micro_usd).toBe(String(computeHourlyMicroUsd(medium)));
	await expect(admitVmResume(vm, data, 60)).resolves.toBeDefined();
});

it("a paused machine's hold is at the new rate before it grows, and its next resume is admitted", async () => {
	data = { ...data, state: "paused", totalRunSeconds: 1100 } as VmData;
	await growAdmittedVm(vm, async () => large, resize);
	expect(events.map((event) => event.split(" ")[0])).toEqual([
		"hold",
		"cap",
		"resize",
	]);
	expect(row.hourly_micro_usd).toBe(String(computeHourlyMicroUsd(large)));
	await expect(admitVmResume(vm, data, 60)).resolves.toBeDefined();
});

it("a growth without an answer never locks the thread out: paid at the higher rate while it may still land, then at the real one", async () => {
	await expect(
		growAdmittedVm(
			vm,
			async () => large,
			async () => {
				throw new Error("socket hang up");
			},
		),
	).rejects.toThrow("socket hang up");
	const at = (rate: typeof large) => String(computeHourlyMicroUsd(rate));
	// It needs more runtime at once: still the larger rate.
	await admitVmResume(vm, data, 3_000);
	expect(row.hourly_micro_usd).toBe(at(large));
	row.updated_at = new Date(Date.now() - 11 * 60_000);
	await admitVmResume(vm, data, 60);
	expect(row.hourly_micro_usd).toBe(at(medium));
});

it("a machine larger than what is paid for, not grown here, is still refused", async () => {
	data = { ...data, resources: large } as VmData;
	await expect(admitVmResume(vm, data, 60)).rejects.toThrow(
		"resources changed",
	);
});

it("decides from the machine as it is under the lease, so a growth that came first is never undone", async () => {
	const seen: unknown[] = [];
	// Another agent's growth landed while this one waited for the lease.
	data = { ...data, resources: large } as VmData;
	await growAdmittedVm(
		vm,
		async (latest) => {
			seen.push(latest.resources);
			return null;
		},
		resize,
	);
	expect(seen).toEqual([large]);
	expect(events).toEqual([]);
});
