import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentProviderId } from "#/domain/agent-provider";
import type { ChatHarnessFacts } from "#/domain/sidebar-chats";
import {
	forgetChatModelChoices,
	noteChatModelChoice,
} from "../sessions/chat-model-choices";
import { useChatHarness } from "./use-chat-harness";

// The hook's state is written, never drawn again, in a static render: what it
// sets is read from the setter.
const set = vi.hoisted(() => ({ last: null as string | null }));
vi.mock("react", async (original) => {
	const react = await original<typeof import("react")>();
	return {
		...react,
		useState: (initial: unknown) => {
			const [value] = react.useState(initial);
			return [
				value,
				(next: string) => {
					set.last = next;
				},
			];
		},
	};
});

const CHAT = "chat-1";
const view = (sent = true) => ({
	agentSessionId: CHAT as string | null,
	items: sent ? [{ kind: "userMessage" }] : [],
});

/** The page's harness, with facts the test changes between calls. */
function page(start: AgentProviderId, facts: { now: ChatHarnessFacts }) {
	let harness: ReturnType<typeof useChatHarness> | undefined;
	function Page() {
		harness = useChatHarness({
			first: () => ({ chatId: null, harnessId: start }),
			factsOf: () => facts.now,
		});
		return null;
	}
	renderToStaticMarkup(<Page />);
	return harness as NonNullable<typeof harness>;
}

beforeEach(() => {
	forgetChatModelChoices();
	set.last = null;
});

describe("the open chat's harness", () => {
	it.each(["codex", "api", null] as const)(
		"stays ytimesy's own for a chat on a computer when a view connected to %s lands",
		(provider) => {
			const chat = page("api", {
				now: {
					onComputer: true,
					listedHarnessId: "codex",
					connectionProvider: provider,
				},
			});
			chat.landed(view(), provider);
			expect(set.last).toBe("api");
		},
	);

	it("goes to ytimesy's own once a chat is found to run on a computer", () => {
		const facts: { now: ChatHarnessFacts } = {
			now: { listedHarnessId: "codex" },
		};
		const chat = page("codex", facts);
		chat.settle(view());
		expect(set.last).toBeNull();
		facts.now = { listedHarnessId: "codex", onComputer: true };
		chat.settle(view());
		expect(set.last).toBe("api");
	});

	it("keeps a cloud model picked for a new chat that nothing was sent in", () => {
		const chat = page("codex", { now: { onComputer: true } });
		noteChatModelChoice(CHAT, "codex", "gpt-6.1-terra");
		chat.landed(view(false), "codex");
		chat.settle(view(false));
		expect(set.last).toBeNull();
	});

	it("follows the cloud for a cloud chat, and only a view that is the chat's own", () => {
		const facts: { now: ChatHarnessFacts } = {
			now: { listedHarnessId: "codex", connectionProvider: "codex" },
		};
		const chat = page("api", facts);
		chat.landed(view(), "codex");
		expect(set.last).toBe("codex");
		set.last = null;
		chat.landed(view(), "api");
		chat.landed(view(), null);
		expect(set.last).toBeNull();
	});

	it("keeps an unsent pick over a landed view, until the chat changes harness itself", () => {
		const facts: { now: ChatHarnessFacts } = {
			now: { listedHarnessId: "api", connectionProvider: "api" },
		};
		const chat = page("api", facts);
		chat.opened(CHAT);
		noteChatModelChoice(CHAT, "codex", "gpt-6.1-terra", Date.now() - 1000);
		// Twice: React may run the update that applies a view again.
		for (let i = 0; i < 2; i++) {
			chat.landed(view(), "api");
			expect(set.last).toBe("codex");
		}
		facts.now = { listedHarnessId: "codex", connectionProvider: "codex" };
		chat.landed(view(), "codex");
		facts.now = { listedHarnessId: "api", connectionProvider: "api" };
		for (let i = 0; i < 2; i++) {
			chat.landed(view(), "api");
			expect(set.last).toBe("api");
		}
	});
});

it("only use-chat-harness.ts sets a chat's harness", () => {
	const src = join(process.cwd(), "src");
	const setters = readdirSync(src, { recursive: true, encoding: "utf8" })
		.filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
		.filter((file) =>
			/\bsetHarnessId\b/.test(readFileSync(join(src, file), "utf8")),
		);
	expect(setters).toEqual(["features/workspace/use-chat-harness.ts"]);
});
