import { describe, expect, it, vi } from "vitest";
import {
	checkTemplates,
	TEMPLATE_CHECK_MAX_REBUILDS,
	type TemplateCheckDeps,
} from "./template-check";

const size = { cpu: 4, memory: 8192, storage: 16384 };
const template = (id: string, active = true) => ({
	workspaceId: id,
	snapshotId: `sh-${id}`,
	active,
});

function deps(over: Partial<TemplateCheckDeps>) {
	const rebuild = vi.fn(async () => "requested" as const);
	const save = vi.fn(async () => undefined);
	return {
		rebuild,
		save,
		d: {
			templates: async () => [template("a")],
			saved: async () => null,
			save,
			source: async () => "vm-a",
			resources: async () => size,
			rebuild,
			...over,
		} satisfies TemplateCheckDeps,
	};
}

describe("the daily template check", () => {
	it("leaves a template whose size is saved alone, without asking for its build machine", async () => {
		const resources = vi.fn(async () => null);
		const t = deps({ saved: async () => size, resources });
		await checkTemplates(t.d);
		expect(resources).not.toHaveBeenCalled();
		expect(t.rebuild).not.toHaveBeenCalled();
	});

	it("saves a missing size while the build machine is still there", async () => {
		const t = deps({});
		expect((await checkTemplates(t.d)).sizesSaved).toBe(1);
		expect(t.save).toHaveBeenCalledWith("sh-a", size);
		expect(t.rebuild).not.toHaveBeenCalled();
	});

	it.each([
		[
			"its build machine is gone and no size was saved",
			{ resources: async () => null },
		],
		[
			"the snapshot itself is gone",
			{ source: async () => "gone" as const, saved: async () => size },
		],
	])("rebuilds an active project when %s", async (_why, over) => {
		const t = deps(over);
		await checkTemplates(t.d);
		expect(t.rebuild).toHaveBeenCalledWith("a");
	});

	it("does not rebuild a project nobody has used lately", async () => {
		const t = deps({
			templates: async () => [template("a", false)],
			resources: async () => null,
		});
		expect((await checkTemplates(t.d)).lost).toBe(1);
		expect(t.rebuild).not.toHaveBeenCalled();
	});

	it("starts only a few rebuilds a day, and one project's trouble never stops the others", async () => {
		const many = Array.from({ length: 12 }, (_, i) => template(String(i)));
		const t = deps({
			templates: async () => many,
			resources: async () => null,
			source: async (id) => {
				if (id === "sh-0") throw new Error("provider unavailable");
				return "vm";
			},
		});
		const result = await checkTemplates(t.d);
		expect(result.failed).toBe(1);
		expect(result.checked).toBe(12);
		expect(t.rebuild).toHaveBeenCalledTimes(TEMPLATE_CHECK_MAX_REBUILDS);
	});
});
