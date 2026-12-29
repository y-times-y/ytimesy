import { expect, it } from "vitest";
import { sendTakesPress } from "./send-press";

it("takes a press that will say what is missing", () => {
	expect(
		sendTakesPress({ text: "Fix the login", canSend: false, blocked: true }),
	).toBe(true);
});

it("stays off with nothing to send, or for a reason the page cannot name", () => {
	expect(sendTakesPress({ text: "  ", canSend: false, blocked: true })).toBe(
		false,
	);
	expect(sendTakesPress({ text: "Hi", canSend: false, blocked: false })).toBe(
		false,
	);
});

it("takes a press whenever the message can go", () => {
	expect(sendTakesPress({ text: "", canSend: true, blocked: false })).toBe(
		true,
	);
});
