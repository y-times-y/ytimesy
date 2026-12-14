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
	renderToStaticMarkup(<ComputersView computers={computers} />);

it("shows an online computer by name and how many chats it has; the chats themselves are thread rows in Threads, not here", () => {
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
	expect(html).toContain("2 chats");
	expect(html).not.toContain("Fix the login");
	expect(html).not.toContain("<li");
});

it("says plainly that a computer is off", () => {
	const html = render([
		{
			id: "d1",
			name: "Studio Mac",
			online: false,
			remoteReads: true,
			list: { status: "ok", rows: [row("c1", "Fix the login")] },
		},
	]);
	expect(html).toContain("Studio Mac");
	expect(html).toContain("offline");
	expect(html).toContain('data-online="false"');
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

it("counts the computer's chats, not its projects' Super agents, and says when the list goes on past what was read", () => {
	const y2 = { ...row("y1", "shop-app"), role: "y2" as const };
	expect(
		computerLine({
			online: true,
			remoteReads: true,
			list: { status: "ok", rows: [row("c1", "x"), row("c2", "y"), y2] },
		}),
	).toBe("2 chats");
	expect(
		computerLine({
			online: true,
			remoteReads: true,
			list: {
				status: "ok",
				rows: [row("c1", "x"), row("c2", "y")],
				more: true,
			},
		}),
	).toBe("2+ chats");
});

it("renders nothing when no computer is paired", () => {
	expect(render([])).toBe("");
});
