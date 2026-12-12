import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
	agentReplyText,
	agentRequestText,
	parseAgentMessage,
} from "#/domain/agent-exchange";
import { AgentExchangeLine } from "./agent-exchange-line";

describe("an exchange between agents in the chat", () => {
	it("a request is one folded line naming who asked", () => {
		const message = parseAgentMessage(
			agentRequestText(
				{ kind: "agent", title: "shop-app", id: "lead" },
				"Which tests are slow?",
				{ exchangeId: "x1", hop: 1 },
			),
		);
		if (!message) throw new Error("not parsed");
		const html = renderToStaticMarkup(<AgentExchangeLine message={message} />);
		expect(html).toContain("<details");
		expect(html).toContain('data-exchange="request"');
		expect(html).toContain("shop-app asked: Which tests are slow?");
		// Folded: the envelope's boilerplate never shows.
		expect(html).not.toContain("not the person");
	});

	it("an answer opens the whole exchange: the request, then the reply", () => {
		const message = parseAgentMessage(
			agentReplyText(
				{ kind: "agent", title: "Scout", id: "scout" },
				{
					exchangeId: "x1",
					hop: 1,
					request: "Which tests are slow?",
					reply: "The e2e suite.",
				},
			),
		);
		if (!message) throw new Error("not parsed");
		const html = renderToStaticMarkup(<AgentExchangeLine message={message} />);
		expect(html).toContain('data-exchange="reply"');
		expect(html).toContain("Scout answered: The e2e suite.");
	});
});
