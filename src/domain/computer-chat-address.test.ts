import { describe, expect, it } from "vitest";
import { computerChatForAddress } from "./computer-chat-address";

const ID = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const entry = (id: string, rows: string[]) => ({
	id,
	list: {
		status: "ok" as const,
		rows: rows.map((row) => ({ id: row })),
	},
});

describe("a computer's chat in the address after a reload", () => {
	it("is the one the address names, when a computer's list holds it", () => {
		expect(
			computerChatForAddress({
				addressChatId: ID,
				openChatId: OTHER,
				computers: [entry("laptop", [OTHER]), entry("desk", [ID])],
			}),
		).toEqual({ chatId: ID, deviceId: "desk" });
	});

	it("is nothing when that chat is already the open one", () => {
		expect(
			computerChatForAddress({
				addressChatId: ID,
				openChatId: ID,
				computers: [entry("desk", [ID])],
			}),
		).toBeNull();
	});

	it("is nothing without a chat in the address, or when no list holds it", () => {
		expect(
			computerChatForAddress({
				addressChatId: null,
				openChatId: OTHER,
				computers: [entry("desk", [ID])],
			}),
		).toBeNull();
		expect(
			computerChatForAddress({
				addressChatId: ID,
				openChatId: OTHER,
				computers: [entry("desk", [OTHER])],
			}),
		).toBeNull();
	});

	it("waits while a list is not read yet", () => {
		expect(
			computerChatForAddress({
				addressChatId: ID,
				openChatId: OTHER,
				computers: [{ id: "desk", list: { status: "loading" as const } }],
			}),
		).toBeNull();
	});
});
