import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionItemId } from "#/domain/ids";
import { customizePrefillFromSearch } from "#/domain/open-customize";
import type { SessionItem } from "#/domain/session-item";
import {
	OPEN_CUSTOMIZE_EVENT,
	OpenCustomizeCard,
	type OpenCustomizeDetail,
	openCustomizeClick,
} from "./open-customize-card";
import { SessionTimeline } from "./session-timeline";

const REQUEST = "Make ytimesy's sidebar compact";

const items: SessionItem[] = [
	{ kind: "userMessage", id: SessionItemId("u1"), text: REQUEST },
	{
		kind: "dynamicToolCall",
		id: SessionItemId("c1"),
		tool: "open_customize",
		input: JSON.stringify({ request: REQUEST }, null, 2),
		status: "completed",
	},
	{
		kind: "agentMessage",
		id: SessionItemId("a1"),
		text: "Customize in the desktop app makes that change.",
	},
];

describe("the Open Customize card", () => {
	beforeEach(() => {
		vi.useFakeTimers();
	});
	afterEach(() => {
		vi.useRealTimers();
	});

	it("shows in the chat with the request and one button, its work folded away or not", () => {
		for (const turnStatus of ["running", "completed"] as const) {
			const html = renderToStaticMarkup(
				<SessionTimeline items={items} turnStatus={turnStatus} />,
			);
			expect(html).toContain('data-kind="open-customize"');
			expect(html).toContain("Make ytimesy&#x27;s sidebar compact");
			expect(html).toContain(">Open Customize<");
		}
	});

	it("links the web to the desktop app's Settings, Mods with the request", () => {
		const html = renderToStaticMarkup(<OpenCustomizeCard request={REQUEST} />);
		const href = /href="(ytimesy:[^"]+)"/
			.exec(html)?.[1]
			?.replaceAll("&amp;", "&");
		expect(href).toBeTruthy();
		expect(customizePrefillFromSearch(new URL(href ?? "").search)).toBe(
			REQUEST,
		);
		// The download offer waits for a click that no app answered.
		expect(html).not.toContain("Download it");
	});

	it("in the desktop app, hands the request to the workspace and does not follow the link", () => {
		const page = new EventTarget();
		const asked: string[] = [];
		page.addEventListener(OPEN_CUSTOMIZE_EVENT, (event) => {
			const detail = (event as CustomEvent<OpenCustomizeDetail>).detail;
			asked.push(detail.request);
			detail.handled = true;
		});
		const onNoApp = vi.fn();
		const click = openCustomizeClick({
			request: REQUEST,
			page,
			visible: () => true,
			onNoApp,
		});
		expect(asked).toEqual([REQUEST]);
		expect(click.handled).toBe(true);
		vi.advanceTimersByTime(5000);
		expect(onNoApp).not.toHaveBeenCalled();
	});

	it("on the web, offers the download when no app took the focus", () => {
		const onNoApp = vi.fn();
		const click = openCustomizeClick({
			request: REQUEST,
			page: new EventTarget(),
			visible: () => true,
			onNoApp,
		});
		expect(click.handled).toBe(false);
		vi.advanceTimersByTime(1900);
		expect(onNoApp).not.toHaveBeenCalled();
		vi.advanceTimersByTime(200);
		expect(onNoApp).toHaveBeenCalledTimes(1);
	});

	it("on the web, offers nothing more when the app opened (the page lost its focus)", () => {
		const page = new EventTarget();
		const onNoApp = vi.fn();
		openCustomizeClick({
			request: REQUEST,
			page,
			visible: () => true,
			onNoApp,
		});
		page.dispatchEvent(new Event("blur"));
		vi.advanceTimersByTime(3000);
		expect(onNoApp).not.toHaveBeenCalled();
	});
});
