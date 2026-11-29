import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { SessionItemId } from "#/domain/ids";
import { AgentMarkdown } from "./agent-markdown-renderer";
import { SessionTimeline } from "./session-timeline";
import { adoptedCodeBlockText } from "./settled-markdown";

const reply = (text: string, streaming: boolean) =>
	renderToStaticMarkup(
		<SessionTimeline
			items={[
				{ kind: "userMessage", id: SessionItemId("u1"), text: "Hi" },
				{ kind: "agentMessage", id: SessionItemId("a1"), text, streaming },
			]}
			turnStatus={streaming ? "running" : "completed"}
		/>,
	);

describe("copy buttons", () => {
	it("offers to copy a finished reply, not one still streaming", () => {
		expect(reply("Hello", false)).toContain('aria-label="Copy reply"');
		expect(reply("Hello", true)).not.toContain('aria-label="Copy reply"');
	});

	it("puts a copy button on every code block", () => {
		const html = renderToStaticMarkup(
			<AgentMarkdown text={'Paste this:\n\n```json\n{ "a": 1 }\n```'} />,
		);
		expect(html).toContain('data-streamdown="code-block-copy-button"');
		expect(html).toContain('aria-label="Copy code"');
	});

	it("copies an adopted code block's code from the block the button sits in", () => {
		const body = { textContent: '{ "a": 1 }\n' };
		const block = {
			querySelector: (selector: string) =>
				selector === '[data-streamdown="code-block-body"]' ? body : null,
		};
		const button = {
			closest: (selector: string) =>
				selector === '[data-streamdown="code-block"]' ? block : null,
		} as unknown as Element;
		expect(adoptedCodeBlockText(button)).toBe('{ "a": 1 }\n');
		const loose = { closest: () => null } as unknown as Element;
		expect(adoptedCodeBlockText(loose)).toBeNull();
	});
});
