import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { ComputersView, computerLine } from "./computers-view";

/**
 * The web's "Computers" section for a local-only user: each paired computer,
 * online or not, with the chats it lists of itself. An off computer shows its
 * name and "offline" and nothing of its chats.
 */
const row = (id: string, title: string, group?: string) => ({
	id,
	title,
	state: "idle",
	updatedAt: 1_700_000_000_000,
	...(group ? { group } : {}),
});

const render = (computers: Parameters<typeof ComputersView>[0]["computers"]) =>
	renderToStaticMarkup(
		<ComputersView
			computers={computers}
			selectedChatId="c2"
			onOpen={() => {}}
		/>,
	);

it("shows an online computer with its chats and their folder names", () => {
	const html = render([
		{
			id: "d1",
			name: "Studio Mac",
			online: true,
			remoteReads: true,
			list: {
				status: "ok",
				rows: [row("c1", "Fix the login", "app"), row("c2", "Write the docs")],
			},
		},
	]);
	expect(html).toContain("Computers");
	expect(html).toContain("Studio Mac");
	expect(html).toContain("Fix the login");
	expect(html).toContain("Write the docs");
	expect(html).toContain(">app<");
	// The open chat is marked.
	expect(html).toMatch(/aria-current="page"[^>]*>[^]*Write the docs/);
});

it("shows an offline computer by name with the word offline and none of its chats", () => {
	const html = render([
		{
			id: "d1",
			name: "Old laptop",
			online: false,
			remoteReads: true,
			list: { status: "idle" },
		},
	]);
	expect(html).toContain("Old laptop");
	expect(html).toContain("offline");
	expect(html).not.toContain("<li");
});

it("says reads are off, and shows no chats, for a computer that turned them off", () => {
	const html = render([
		{
			id: "d1",
			name: "Studio Mac",
			online: true,
			remoteReads: false,
			list: { status: "idle" },
		},
	]);
	expect(html).toContain("Reading is off on this computer");
	expect(html).not.toContain("<li");
});

it("says why a list could not be read, in a short line", () => {
	expect(
		computerLine({
			online: true,
			remoteReads: true,
			list: { status: "error", code: "denied" },
		}),
	).toBe("This computer did not allow this browser.");
	expect(
		computerLine({
			online: true,
			remoteReads: true,
			list: { status: "error", code: "computer-off" },
		}),
	).toBe("offline");
	expect(
		computerLine({
			online: true,
			remoteReads: true,
			list: { status: "loading" },
		}),
	).toBe("Reading");
	expect(
		computerLine({
			online: true,
			remoteReads: true,
			list: { status: "ok", rows: [] },
		}),
	).toBe("No chats yet");
	expect(
		computerLine({
			online: true,
			remoteReads: true,
			list: { status: "ok", rows: [row("c1", "x")] },
		}),
	).toBe("1 chat");
});

it("shows a chat with no title as an untitled chat, never the id", () => {
	const html = render([
		{
			id: "d1",
			name: "Mac",
			online: true,
			remoteReads: true,
			list: {
				status: "ok",
				rows: [row("abcdef12-0000-4000-8000-000000000000", "")],
			},
		},
	]);
	expect(html).toContain("Untitled chat");
	expect(html).not.toContain("abcdef12");
});

it("renders nothing when no computer is paired", () => {
	expect(render([])).toBe("");
});
