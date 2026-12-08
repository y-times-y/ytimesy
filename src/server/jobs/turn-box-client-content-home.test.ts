import { describe, expect, it } from "vitest";
import { TurnBoxTurnSession } from "./turn-box-client";

/** A session with only the grant gate set: the one thing contentHomeKnown reads. */
function sessionWithGate(wait: Promise<unknown>) {
	const session = Object.create(TurnBoxTurnSession.prototype) as {
		grantGate: { wait: Promise<unknown> };
		contentHomeKnown(): Promise<void>;
	};
	session.grantGate = { wait };
	return session;
}

describe("contentHomeKnown", () => {
	it("waits for the server's answer before it resolves", async () => {
		let answer!: () => void;
		const session = sessionWithGate(
			new Promise<void>((resolve) => {
				answer = resolve;
			}),
		);
		let known = false;
		const waiting = session.contentHomeKnown().then(() => {
			known = true;
		});
		await Promise.resolve();
		expect(known).toBe(false);
		answer();
		await waiting;
		expect(known).toBe(true);
	});

	it("resolves, never throws, when the server refused or never answered", async () => {
		const refused = Promise.reject(new Error("refused"));
		refused.catch(() => undefined);
		await expect(sessionWithGate(refused).contentHomeKnown()).resolves.toBe(
			undefined,
		);
	});
});
