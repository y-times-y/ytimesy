import { describe, expect, it, vi } from "vitest";
import { ec2TemplateName } from "#/domain/ec2-template";
import {
	templatesToRemove,
	TEMPLATE_GRACE_MS,
	sweepEc2Templates,
} from "./ec2-template-sweep";

const NOW = new Date("2026-12-20T00:00:00Z");
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 86_400_000);

describe("templatesToRemove", () => {
	const current = ec2TemplateName("project-a", daysAgo(3));
	const superseded = ec2TemplateName("project-a", daysAgo(10));
	const justSuperseded = ec2TemplateName("project-a", daysAgo(0.1));
	const orphan = ec2TemplateName("deleted-project", daysAgo(20));

	it("keeps the current template of each project and anything newer than the grace period", () => {
		expect(
			templatesToRemove({
				held: [current, superseded, justSuperseded, orphan],
				current: new Set([current]),
				now: NOW,
			}),
		).toEqual([superseded, orphan].sort());
	});

	it("removes nothing when the current set is unknown, and ignores names that are not templates", () => {
		expect(
			templatesToRemove({ held: [superseded], current: null, now: NOW }),
		).toEqual([]);
		expect(
			templatesToRemove({
				held: ["not-ours", "p-short"],
				current: new Set(),
				now: NOW,
			}),
		).toEqual([]);
	});

	it("has a grace period of at least a day", () => {
		expect(TEMPLATE_GRACE_MS).toBeGreaterThanOrEqual(86_400_000);
	});
});

describe("sweepEc2Templates", () => {
	const current = ec2TemplateName("project-a", daysAgo(3));
	const old = ec2TemplateName("project-a", daysAgo(10));

	it("removes old templates and is idempotent", async () => {
		const held = new Set([current, old]);
		const remove = vi.fn(async (name: string) => {
			held.delete(name);
		});
		const deps = {
			held: async () => [...held],
			current: async () => new Set([current]),
			remove,
			now: () => NOW,
		};
		expect(await sweepEc2Templates(deps)).toEqual({ removed: [old] });
		expect(await sweepEc2Templates(deps)).toEqual({ removed: [] });
		expect(remove).toHaveBeenCalledTimes(1);
	});

	it("does nothing when the database read fails, and carries on past one failed removal", async () => {
		const remove = vi.fn(async () => {});
		expect(
			await sweepEc2Templates({
				held: async () => [old],
				current: async () => {
					throw new Error("database down");
				},
				remove,
				now: () => NOW,
			}),
		).toEqual({ removed: [] });
		expect(remove).not.toHaveBeenCalled();

		const second = ec2TemplateName("project-b", daysAgo(12));
		const flaky = vi.fn(async (name: string) => {
			if (name === old) throw new Error("host down");
		});
		const result = await sweepEc2Templates({
			held: async () => [old, second],
			current: async () => new Set<string>(),
			remove: flaky,
			now: () => NOW,
		});
		expect(result).toEqual({ removed: [second] });
	});
});
