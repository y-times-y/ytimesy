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

const { FilesInspector } = await import("./files-inspector");
const { localExplorerQuery, localSourceQuery } = await import(
	"./local-chat-files"
);

const local = {
	folder: "/work/app",
	sessionId: "abcdef12-0000-4000-8000-000000000000",
};

function render(paths: string[] | undefined, text = "export const a = 1;") {
	const client = new QueryClient();
	if (paths) {
		client.setQueryData(localExplorerQuery(local).queryKey, {
			root: null,
			paths,
		});
		const first = paths[0] ?? "";
		client.setQueryData([...localSourceQuery(local, first).queryKey], {
			path: first,
			text,
		});
	}
	return renderToStaticMarkup(
		<QueryClientProvider client={client}>
			<FilesInspector
				changes={[]}
				onSelectPath={() => undefined}
				local={local}
			/>
		</QueryClientProvider>,
	);
}

it("a local chat shows its worktree as the tree, and never touches the cloud", () => {
	const html = render(["README.md", "src/a.ts"]);
	expect(html).toContain("README.md");
	expect(html).toContain("a.ts");
	expect(html).not.toMatch(/Wak(e|ing)/);
	expect(html).not.toContain("computer is asleep");
	for (const fn of Object.values(cloud)) expect(fn).not.toHaveBeenCalled();
});

it("an empty worktree shows the normal empty state", () => {
	expect(render([])).toContain("No files in this checkout.");
});
