import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

vi.mock("@tanstack/react-start", () => ({ useServerFn: (fn: unknown) => fn }));
vi.mock("./local-import.fn", () => ({
	createLocalImportFn: vi.fn(),
	localImportStatusFn: vi.fn(),
	cancelLocalImportFn: vi.fn(),
}));

const { ContinueSessionCard, copyButtonLabel } = await import(
	"./continue-session-card"
);

it("reads Copied briefly after a copy, then Copy again", () => {
	expect(copyButtonLabel({ copied: false, justCopied: false })).toBe(
		"Copy prompt",
	);
	expect(copyButtonLabel({ copied: true, justCopied: true })).toBe("Copied");
	expect(copyButtonLabel({ copied: true, justCopied: false })).toBe(
		"Copy again",
	);
});

it("names each agent's mark in a tooltip", () => {
	const html = renderToStaticMarkup(
		<QueryClientProvider client={new QueryClient()}>
			<ContinueSessionCard githubConnected />
		</QueryClientProvider>,
	);
	expect(html).toContain('title="Claude Code"');
	expect(html).toContain('title="Cursor"');
	expect(html).toContain('width="18"');
	expect(html).toContain("Copy prompt");
});

it("server-renders both the browser's and the desktop's control, for CSS to pick", () => {
	const html = renderToStaticMarkup(
		<QueryClientProvider client={new QueryClient()}>
			<ContinueSessionCard githubConnected />
		</QueryClientProvider>,
	);
	expect(html).toMatch(/continue-card-web-only[^>]*>.*Copy prompt/);
	expect(html).toMatch(
		/continue-card-desktop-only[^>]*>.*Choose a session on this computer/,
	);
	expect(html).toContain("Paste it into your local coding agent.");
	expect(html).toContain("Continue it in the cloud.");
});
