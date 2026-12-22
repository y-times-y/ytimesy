import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { loadMod, placeModSlots } from "#/domain/mod-registry";
import { EXAMPLE_MODS } from "./examples";
import {
	modThreads,
	overlaysHidden,
	pageBadges,
	surfaceCall,
	threadBadgeKey,
	threadBadges,
} from "./mod-surface-services";
import { surfaceSlotsStore } from "./mod-surfaces-store";

vi.mock("./mod-host", () => ({ modRuntime: { emit: vi.fn() } }));

const { ModReplySegments } = await import("./mod-reply-blocks");
const { modThreadOf, modThreadsOf } = await import("./mod-small-slots");

describe("a reply with no block a mod draws", () => {
	it("renders exactly as before: one Markdown segment with the reply's own key (the server's page too)", () => {
		const seen: [string, string][] = [];
		const html = renderToStaticMarkup(
			<ModReplySegments
				text={"Here:\n```chart\n{}\n```"}
				segmentKey="m1:0"
				markdown={(text, key) => {
					seen.push([text, key]);
					return <p>{text}</p>;
				}}
			/>,
		);
		expect(seen).toEqual([["Here:\n```chart\n{}\n```", "m1:0"]]);
		expect(html).not.toContain("mod-reply-block");
	});
});

describe("the surfaces' calls on the page", () => {
	it("keeps a page's count, a thread's badge and an overlay's state by slot", () => {
		surfaceCall("notebook", {
			method: "badge.set",
			slot: "notebook",
			count: 3,
		});
		expect(pageBadges.get("notebook:notebook")).toBe(3);
		surfaceCall("notebook", {
			method: "badge.set",
			slot: "notebook",
			count: 0,
		});
		expect(pageBadges.get("notebook:notebook")).toBe(0);

		surfaceCall("stale", {
			method: "threads.badge",
			slot: "age",
			thread: "chat-1",
			text: "Stale 3d",
			tone: "warning",
		});
		expect(threadBadges.get(threadBadgeKey("stale:age", "chat-1"))).toEqual({
			text: "Stale 3d",
			tone: "warning",
		});
		surfaceCall("stale", {
			method: "threads.badge",
			slot: "age",
			thread: "chat-1",
			text: "",
			tone: "neutral",
		});
		expect(threadBadges.get(threadBadgeKey("stale:age", "chat-1"))).toBeNull();

		surfaceCall("timer", { method: "overlay.hide", slot: "t" });
		expect(overlaysHidden.get("timer:t")).toBe(true);
		surfaceCall("timer", { method: "overlay.show", slot: "t" });
		expect(overlaysHidden.get("timer:t")).toBe(false);
	});

	it("lists the threads the sidebar registered, and none once it is gone", () => {
		const remove = modThreads.setReader(() => [
			modThreadOf(
				{
					id: "c1",
					title: "Fix login",
					updatedAt: "2026-12-01T10:00:00.000Z",
					waitingOn: "question",
				} as never,
				"shop-app",
			),
		]);
		expect(surfaceCall("m", { method: "threads.list" })).toEqual([
			{
				id: "c1",
				title: "Fix login",
				project: "shop-app",
				status: "needs-you",
				updatedAt: Date.parse("2026-12-01T10:00:00.000Z"),
			},
		]);
		remove();
		expect(surfaceCall("m", { method: "threads.list" })).toEqual([]);
	});

	it("leaves a project's Super agent chat out, as the sidebar's thread list does", () => {
		const chat = (id: string, title: string, role?: "y2") =>
			({ id, title, role, updatedAt: "2026-12-01T10:00:00.000Z" }) as never;
		const listed = modThreadsOf(
			[
				{
					project: { id: "p1", name: "shop-app" },
					chats: [
						chat("y2", "\u2063ytimesy-child-event:y2:1797902830506", "y2"),
						chat("c1", "Fix login"),
					],
				},
			],
			(project) => project.name,
		);
		expect(listed.map((thread) => thread.title)).toEqual(["Fix login"]);
		expect(listed[0]?.project).toBe("shop-app");
	});
});

describe("the published surfaces", () => {
	it("hold every example's surfaces, one store for every reader", () => {
		const mods = EXAMPLE_MODS.map((example) =>
			loadMod({ folder: example.id, files: example.files }),
		).filter((mod) => mod !== null);
		const slots = placeModSlots(mods, { safeMode: false, off: new Set() });
		surfaceSlotsStore.set(slots);
		expect(surfaceSlotsStore.get().replyBlocks.map((p) => p.key)).toEqual([
			"charts:chart",
			"checklist:checklist",
		]);
		expect(surfaceSlotsStore.get().pages.map((p) => p.key)).toEqual([
			"notebook:notebook",
		]);
		expect(
			surfaceSlotsStore
				.get()
				.paletteCommands.map((p) => [p.key, p.slot.shortcut?.key ?? null]),
		).toEqual([
			["focus-timer:show", null],
			["review-shortcuts:review", "e"],
			["review-shortcuts:plan", "l"],
		]);
	});
});
