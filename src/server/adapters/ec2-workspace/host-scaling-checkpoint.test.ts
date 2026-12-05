import { describe, expect, it, vi } from "vitest";
import { Ec2WorkspaceHostError } from "./client";
import { checkpointForScaleDown } from "./host-scaling-checkpoint";

const chat = {
	id: "chat-1",
	userId: "u",
	projectId: "p",
	providerRef: "ws-1",
};

function setup(over: {
	describe?: () => Promise<{ state: "running" | "paused" | "missing" }>;
	hosts?: { health: object | null }[];
	save?: () => Promise<"saved" | "unchanged" | "no-repository" | "failed">;
}) {
	const markSaved = vi.fn(async (_id: string, _at: Date) => {});
	const log = vi.fn((_line: string) => {});
	const save = vi.fn(over.save ?? (async () => "saved" as const));
	const deps = {
		describe: over.describe ?? (async () => ({ state: "running" as const })),
		health: async () => over.hosts ?? [{ health: {} }],
		markSaved,
		save,
		log,
	};
	return { deps, markSaved, log, save };
}

const notFound = (): never => {
	throw new Ec2WorkspaceHostError("describe", 404, "EC2 workspace not found");
};

describe("checkpointForScaleDown", () => {
	it("a workspace no host has (every host answers) holds nothing to save: marked saved, one counts-only line", async () => {
		const t = setup({ describe: async () => notFound() });
		expect(await checkpointForScaleDown(chat, t.deps)).toBe("unchanged");
		expect(t.markSaved).toHaveBeenCalledWith("chat-1", expect.any(Date));
		expect(t.save).not.toHaveBeenCalled();
		expect(t.log).toHaveBeenCalledTimes(1);
		const line = String(t.log.mock.calls[0]?.[0]);
		expect(JSON.parse(line)).toMatchObject({ event: "ec2.wip_workspace_gone" });
		expect(line).not.toContain("chat-1");
		expect(line).not.toContain("ws-1");
	});

	it("a host reporting the workspace missing is the same", async () => {
		const t = setup({ describe: async () => ({ state: "missing" }) });
		expect(await checkpointForScaleDown(chat, t.deps)).toBe("unchanged");
		expect(t.markSaved).toHaveBeenCalled();
	});

	it("not found while a host does not answer is not proof: it fails and marks nothing", async () => {
		const t = setup({
			describe: async () => notFound(),
			hosts: [{ health: {} }, { health: null }],
		});
		expect(await checkpointForScaleDown(chat, t.deps)).toBe("failed");
		expect(t.markSaved).not.toHaveBeenCalled();
	});

	it("no hosts listed is not proof either", async () => {
		const t = setup({ describe: async () => notFound(), hosts: [] });
		expect(await checkpointForScaleDown(chat, t.deps)).toBe("failed");
	});

	it("other describe errors fail", async () => {
		const t = setup({
			describe: async () => {
				throw new Ec2WorkspaceHostError("describe", 500, "boom");
			},
		});
		expect(await checkpointForScaleDown(chat, t.deps)).toBe("failed");
		expect(t.markSaved).not.toHaveBeenCalled();
	});

	it("a present workspace whose push fails stays failed", async () => {
		const t = setup({ save: async () => "failed" });
		expect(await checkpointForScaleDown(chat, t.deps)).toBe("failed");
		expect(t.markSaved).not.toHaveBeenCalled();
	});

	it("a present workspace is pushed as before", async () => {
		const t = setup({});
		expect(await checkpointForScaleDown(chat, t.deps)).toBe("saved");
		expect(t.save).toHaveBeenCalledTimes(1);
	});
});
