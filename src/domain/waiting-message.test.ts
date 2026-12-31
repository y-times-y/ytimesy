import { describe, expect, it } from "vitest";
import { agentRequestText } from "./agent-exchange";
import { steeringTexts } from "./agent-steering";
import { peerMessageText } from "./thread-peer";
import { waitingWords } from "./waiting-message";

describe("a waiting message's words", () => {
	it("the person's have no name on them", () => {
		expect(waitingWords({ text: "then the tests", sentBy: "person" })).toEqual({
			from: null,
			text: "then the tests",
		});
		expect(waitingWords({ text: "from before the mark" }).from).toBeNull();
	});

	it("a Super agent's say so", () => {
		expect(
			waitingWords({ text: "Use the v2 API", sentBy: "super-agent" }),
		).toEqual({ from: "Super agent", text: "Use the v2 API" });
	});

	it("another thread's show its name and not the lines meant for the agent", () => {
		const from = { kind: "thread", title: "Fix the login", id: "t1" } as const;
		const asked = agentRequestText(from, "Which port?", {
			exchangeId: "e1",
			hop: 1,
		});
		const shown = { from: "Fix the login", text: "Which port?" };
		expect(waitingWords({ text: asked, sentBy: "super-agent" })).toEqual(shown);
		expect(
			waitingWords({ text: peerMessageText(from, "Which port?") }),
		).toEqual(shown);
	});

	it("a lead's to its helper", () => {
		const { text } = steeringTexts({
			sender: { kind: "parent", title: "Main chat", id: "p" },
			message: "Skip the docs",
			messageId: "m",
		});
		expect(waitingWords({ text, sentBy: "lead" })).toEqual({
			from: "Main",
			text: "Skip the docs",
		});
	});
});
