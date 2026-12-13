import { describe, expect, it } from "vitest";
import {
	addSuperAgentInput,
	moveSuperAgent,
	orderedSuperAgents,
	SUPER_AGENT_NAME_LIMIT,
	SUPER_AGENT_ROLE_LIMIT,
	type SuperAgent,
	superAgentLabel,
	superAgentMeta,
	superAgentsOverview,
	updateSuperAgentInput,
	wakeRouteFor,
} from "./super-agents";

const agent = (
	id: string,
	rank: number,
	extra: Partial<SuperAgent> = {},
): SuperAgent => ({
	id,
	projectId: "p1",
	name: null,
	role: null,
	rank,
	askFirst: false,
	...extra,
});

describe("several Super agents per project", () => {
	it("keeps the primary first, then the others by rank", () => {
		const list = orderedSuperAgents([
			agent("c", 2),
			agent("a", 0),
			agent("b", 1),
		]);
		expect(list.map((item) => item.id)).toEqual(["a", "b", "c"]);
	});

	it("an existing project's one Super agent reads as before: the project's name and no role", () => {
		const primary = agent("a", 0);
		expect(superAgentLabel(primary, "shop-app")).toBe("shop-app");
		expect(superAgentMeta(primary, "2 working")).toBe("2 working");
	});

	it("a named agent shows its name, and its role under it", () => {
		const research = agent("b", 1, { name: "Scout", role: "research" });
		expect(superAgentLabel(research, "shop-app")).toBe("Scout");
		expect(superAgentMeta(research, "2 working")).toBe("research");
	});

	it("checks a new agent's name and role: one short line each", () => {
		expect(
			addSuperAgentInput.parse({ name: "  Scout ", role: " research " }),
		).toEqual({ name: "Scout", role: "research" });
		expect(() => addSuperAgentInput.parse({ name: "", role: "x" })).toThrow();
		expect(() =>
			addSuperAgentInput.parse({
				name: "x".repeat(SUPER_AGENT_NAME_LIMIT + 1),
			}),
		).toThrow();
		expect(() =>
			addSuperAgentInput.parse({
				name: "Scout",
				role: "x".repeat(SUPER_AGENT_ROLE_LIMIT + 1),
			}),
		).toThrow();
		// A role is one line.
		expect(
			addSuperAgentInput.parse({ name: "Scout", role: "research\nand more" })
				.role,
		).toBe("research and more");
	});

	it("an update may change the name, the role or ask-first alone", () => {
		expect(updateSuperAgentInput.parse({ id: "b", role: "" })).toEqual({
			id: "b",
			role: "",
		});
		expect(updateSuperAgentInput.parse({ id: "b", askFirst: true })).toEqual({
			id: "b",
			askFirst: true,
		});
	});

	it("moves an added agent up or down among the added ones; the primary stays first", () => {
		const list = [agent("a", 0), agent("b", 1), agent("c", 2)];
		expect(moveSuperAgent(list, "c", "up")).toEqual([
			{ id: "c", rank: 1 },
			{ id: "b", rank: 2 },
		]);
		expect(moveSuperAgent(list, "b", "down")).toEqual([
			{ id: "c", rank: 1 },
			{ id: "b", rank: 2 },
		]);
		// The first added one cannot pass the primary; the primary does not move.
		expect(moveSuperAgent(list, "b", "up")).toEqual([]);
		expect(moveSuperAgent(list, "a", "down")).toEqual([]);
		expect(moveSuperAgent(list, "c", "down")).toEqual([]);
	});

	it("lists the other Super agents to one of them, with names and roles", () => {
		const list = [
			agent("a", 0),
			agent("b", 1, { name: "Scout", role: "research" }),
			agent("c", 2, { name: "Notes", role: "release notes" }),
		];
		const text = superAgentsOverview(list, "b", "shop-app");
		expect(text).toContain('"Notes" (id c): release notes');
		expect(text).toContain('"shop-app" (id a): primary');
		expect(text).not.toContain("(id b)");
	});
});

describe("which Super agent a thread's wake goes to", () => {
	const agents = [agent("a", 0), agent("b", 1), agent("c", 2)];

	it("the Super agent that started the thread", () => {
		expect(wakeRouteFor({ ownerId: "b", agents })).toBe("b");
	});

	it("the primary for a thread the person started", () => {
		expect(wakeRouteFor({ ownerId: null, agents })).toBe("a");
	});

	it("the primary when the thread's agent was removed", () => {
		expect(wakeRouteFor({ ownerId: "gone", agents })).toBe("a");
	});

	it("no one when the project has no Super agent", () => {
		expect(wakeRouteFor({ ownerId: "b", agents: [] })).toBeNull();
	});
});
