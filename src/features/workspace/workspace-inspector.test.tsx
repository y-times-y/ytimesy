import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

const cloud = vi.hoisted(() => ({
	listWorkspaceExplorerFn: vi.fn(),
	readWorkspaceSourceFn: vi.fn(),
	readWorkspaceSourcesFn: vi.fn(),
	wakeWorkspaceMachineFn: vi.fn(),
	writeWorkspaceSourceFn: vi.fn(),
}));
vi.mock("@tanstack/react-start", () => ({
	useServerFn: (fn: unknown) => fn,
}));
vi.mock("./explorer.fn", () => cloud);
// Panels this test does not open pull in the whole server-function tree.
vi.mock("../canvas/canvas-inspector", () => ({ CanvasInspector: () => null }));
vi.mock("./desktop-inspector", () => ({ DesktopInspector: () => null }));
vi.mock("./diff-inspector", () => ({ DiffInspector: () => null }));
vi.mock("./terminal-inspector", () => ({ TerminalInspector: () => null }));

const { WorkspaceInspector } = await import("./workspace-inspector");

function render(props: { local?: { folder: string; sessionId: string } }) {
	return renderToStaticMarkup(
		<QueryClientProvider client={new QueryClient()}>
			<WorkspaceInspector
				collapsed={false}
				activeView="files"
				onActiveViewChange={() => undefined}
				desktop={{ status: "stopped" }}
				desktopBusy={false}
				onStartDesktop={() => undefined}
				overview={null}
				onComputer
				{...props}
			/>
		</QueryClientProvider>,
	);
}

it("a chat on another computer says where to browse its files, with no wake button", () => {
	const html = render({});
	expect(html).toContain(
		"Open this chat in ytimesy on the computer it runs on to browse its files.",
	);
	expect(html).not.toMatch(/Wak(e|ing)/);
	for (const fn of Object.values(cloud)) expect(fn).not.toHaveBeenCalled();
});

it("renders on the server with no window, for a computer chat offering the terminal", () => {
	expect(typeof window).toBe("undefined");
	const html = render({
		local: {
			folder: "/work/app",
			sessionId: "abcdef12-0000-4000-8000-000000000000",
		},
	});
	// The desktop-only terminal entry lives in the closed menu, so the server
	// HTML does not depend on the bridge.
	expect(html).toContain('aria-label="Open workspace view"');
});

it("a chat on this computer shows the Files panel, not the message", async () => {
	const props = {
		local: {
			folder: "/work/app",
			sessionId: "abcdef12-0000-4000-8000-000000000000",
		},
	};
	// The Files panel is a lazy chunk: the first render shows its fallback and
	// starts the load, the second (after the chunk resolved) shows the panel.
	let html = render(props);
	for (
		let tries = 0;
		tries < 60 && !html.includes("Workspace files");
		tries++
	) {
		await new Promise((resolve) => setTimeout(resolve, 100));
		html = render(props);
	}
	expect(html).toContain('aria-label="Workspace files"');
	expect(html).not.toContain("Open this chat in ytimesy");
});
