import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

vi.mock("@tanstack/react-start", () => ({
	useServerFn: (fn: unknown) => fn,
	createServerFn: () => ({}),
}));
vi.mock("./codex-session.fn", () => ({
	pollCodexLogin: vi.fn(),
	startChatgptSignIn: vi.fn(),
}));

vi.mock("./subscription-accounts.fn", () => ({
	startAddChatgptAccountFn: vi.fn(),
}));

import { ChatgptSignIn, ChatgptSignInSteps } from "./chatgpt-sign-in";

it("tells people to turn on device code sign-in in ChatGPT's security settings", () => {
	const html = renderToStaticMarkup(
		<QueryClientProvider client={new QueryClient()}>
			<ChatgptSignIn />
		</QueryClientProvider>,
	);
	expect(html).toContain("<strong>Turn on device code sign-in</strong>");
	expect(html).toContain('href="https://chatgpt.com/#settings/Security"');
});

it("leaves the hint to a settings row that shows it below its description", () => {
	const html = renderToStaticMarkup(
		<QueryClientProvider client={new QueryClient()}>
			<ChatgptSignIn showHint={false} />
		</QueryClientProvider>,
	);
	expect(html).toContain("Sign in with ChatGPT");
	expect(html).not.toContain("device code sign-in");
});

function steps(onPhone: boolean) {
	return renderToStaticMarkup(
		<ChatgptSignInSteps
			userCode="ABCD-12345"
			verificationUrl="https://auth.openai.com/codex/device"
			onPhone={onPhone}
			renewing={false}
			onNewCode={vi.fn()}
		/>,
	);
}

it("puts ChatGPT's setting before the code, and offers a new code after it", () => {
	const html = steps(false);
	const order = [
		'href="https://chatgpt.com/#settings/Security"',
		"ABCD-12345",
		'aria-label="Copy code"',
		'href="https://auth.openai.com/codex/device"',
		"Get a new code",
	].map((part) => html.indexOf(part));
	expect(order).not.toContain(-1);
	expect(order).toEqual([...order].sort((a, b) => a - b));
	expect(html).not.toContain("ChatGPT app opened instead?");
});

it("tells a phone how to keep a link in the browser when ChatGPT's app takes it", () => {
	expect(steps(true)).toContain("ChatGPT app opened instead?");
});
