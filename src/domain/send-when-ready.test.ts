import { expect, it } from "vitest";
import {
	dropWaitingMessage,
	keepWaitingMessage,
	readWaitingMessage,
	waitingMessageStep,
} from "./send-when-ready";

function tab() {
	const map = new Map<string, string>();
	return {
		getItem: (key: string) => map.get(key) ?? null,
		setItem: (key: string, value: string) => void map.set(key, value),
		removeItem: (key: string) => void map.delete(key),
	};
}

it("keeps a message over a reload, for half an hour, until it is dropped", () => {
	const storage = tab();
	keepWaitingMessage(storage, { text: "Fix it", at: 1000 });
	expect(readWaitingMessage(storage, 2000)?.text).toBe("Fix it");
	expect(readWaitingMessage(storage, 1000 + 31 * 60_000)).toBeNull();
	dropWaitingMessage(storage);
	expect(readWaitingMessage(storage, 2000)).toBeNull();
});

it("never throws when the tab has no storage", () => {
	const broken = {
		getItem: () => {
			throw new Error("no");
		},
		setItem: () => {
			throw new Error("no");
		},
		removeItem: () => {
			throw new Error("no");
		},
	};
	keepWaitingMessage(broken, { text: "a", at: 1 });
	dropWaitingMessage(broken);
	expect(readWaitingMessage(broken, 2)).toBeNull();
});

it("sends once nothing blocks it, and never a text the person changed", () => {
	const waiting = { text: "Fix it", at: 1 };
	expect(waitingMessageStep({ waiting: null, draft: "", blocked: false })).toBe(
		"none",
	);
	expect(waitingMessageStep({ waiting, draft: "Fix it", blocked: true })).toBe(
		"wait",
	);
	expect(
		waitingMessageStep({ waiting, draft: "Fix it ", blocked: false }),
	).toBe("send");
	expect(waitingMessageStep({ waiting, draft: "Other", blocked: false })).toBe(
		"drop",
	);
});
