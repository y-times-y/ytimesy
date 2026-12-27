import { expect, it, vi } from "vitest";
import type { SessionItem } from "#/domain/session-item";
import { createLocalHelperWaits } from "./local-helper-waits";
import { type LocalHelperRecord, memoryHelperStorage } from "./local-helpers";

const now = Date.UTC(2026, 11, 26, 12);
const command = (id: string, more: object = {}) =>
	({
		kind: "dynamicToolCall",
		id: `card-${id}`,
		tool: "wake_me",
		status: "completed",
		background: {
			id,
			label: "the tests",
			startedAt: now - 1,
			wake: true,
			...more,
		},
	}) as unknown as SessionItem;

function setup(taskState = "waiting") {
	const storage = memoryHelperStorage();
	storage.put({
		id: "helper",
		parentId: "chat",
		rootId: "chat",
		taskState,
		budget: null,
	} as LocalHelperRecord);
	const items: Record<string, SessionItem[]> = {
		chat: [command("own")],
		helper: [
			command("a"),
			command("ended", { exitCode: 0, endedAt: now }),
			command("server", { wake: undefined }),
		],
	};
	const stopCommand = vi.fn();
	const endOf = vi.fn();
	const waits = createLocalHelperWaits({
		storage,
		items: (chatId) => items[chatId] ?? [],
		wakes: { ofHelper: () => [], endOf },
		unread: () => false,
		stopCommand,
		now: () => now,
	});
	return { waits, items, storage, stopCommand, endOf };
}

it("a helper waits for the commands it asked to be woken by, and its chat shows them", () => {
	const { waits, items } = setup();
	expect(waits.waitsFor("helper", items.helper ?? [])).toEqual(["the tests"]);
	expect(waits.pending("helper")).toBe(true);
	expect(waits.shownBelow("chat")).toEqual([
		{ id: "a", reason: "the tests", problem: null, helperId: "helper" },
	]);
	expect(waits.commandWakes("chat")).toEqual({ running: 2, today: 3 });
});

it("one told to stop waits for nothing", () => {
	const { waits, items, storage } = setup();
	storage.put({
		...(storage.get("helper") as LocalHelperRecord),
		budget: { stopAtStep: 3 } as never,
	});
	expect(waits.waitsFor("helper", items.helper ?? [])).toEqual([]);
});

it("ending its waits stops only the commands it waited for", () => {
	const { waits, stopCommand, endOf } = setup("idle");
	expect(waits.shownBelow("chat")).toEqual([]);
	waits.end(["helper"]);
	expect(endOf).toHaveBeenCalledWith(["helper"]);
	expect(stopCommand.mock.calls).toEqual([["helper", "a"]]);
});
