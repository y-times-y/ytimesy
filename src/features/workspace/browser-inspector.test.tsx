import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("./browser-inspector.css", () => ({}));

const { BrowserPanelView, browserPanelModel } = await import(
	"./browser-inspector"
);

const page = {
	chatId: "c",
	kind: "state" as const,
	url: "http://localhost:3000/",
	title: "My app",
	loading: false,
	canGoBack: true,
	canGoForward: false,
	agentActive: false,
	userControl: false,
};

const noop = () => undefined;
function render(
	state: Parameters<typeof BrowserPanelView>[0]["state"],
	extra: Partial<Parameters<typeof BrowserPanelView>[0]> = {},
) {
	return renderToStaticMarkup(
		<BrowserPanelView
			state={state}
			address={state?.url ?? ""}
			error={null}
			onAddressChange={noop}
			onNavigate={noop}
			onBack={noop}
			onForward={noop}
			onReload={noop}
			onTakeControl={noop}
			onHandBack={noop}
			onClear={noop}
			{...extra}
		/>,
	);
}

describe("the Browser panel", () => {
	it("shows an empty tab with an address bar before any page is open", () => {
		const html = render(null);
		expect(html).toContain('aria-label="Browser"');
		expect(html).toContain('aria-label="Address"');
		expect(html).toContain("Nothing open.");
		expect(html).toContain('data-empty="true"');
		// Back, forward and reload have nothing to do yet.
		expect(html.match(/disabled=""/g)?.length).toBe(3);
		expect(html).not.toContain("Agent is using this page");
	});

	it("shows the page's address, with back available and forward not", () => {
		const html = render(page);
		expect(html).toContain('value="http://localhost:3000/"');
		expect(html).toContain('data-empty="false"');
		expect(html).not.toContain("Nothing open.");
		expect(html).toMatch(/aria-label="Back"[^>]*title="Back"\s*>/);
		expect(html).toMatch(/aria-label="Forward"[^>]*disabled=""/);
		expect(html).toContain('title="My app"');
	});

	it("says the agent is using the page and offers Stop, with the details in a tooltip", () => {
		const html = render({ ...page, agentActive: true });
		expect(html).toContain("Agent is using this page");
		expect(html).toContain(">Stop</button>");
		expect(html).toContain('title="Take control.');
		expect(html).not.toContain("You are in control");
	});

	it("says the person is in control, and offers to hand the page back", () => {
		const html = render({ ...page, agentActive: true, userControl: true });
		expect(html).toContain("You are in control");
		expect(html).toContain("Hand back");
		expect(html).not.toContain("Agent is using this page");
	});

	it("shows an address error and a cleared note in short lines", () => {
		expect(render(page, { error: "That address is not valid." })).toContain(
			'role="alert">That address is not valid.',
		);
		expect(render(page, { cleared: true })).toContain("Browsing data cleared.");
	});

	it("keeps the copy short: no paragraph in the panel", () => {
		const html = render({ ...page, agentActive: true });
		const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
		expect(text.length).toBeLessThan(120);
	});

	it("has no emoji", () => {
		expect(render({ ...page, agentActive: true })).not.toMatch(
			/[\u{1F300}-\u{1FAFF}\u{2600}-\u{27BF}]/u,
		);
	});
});

describe("what the toolbar shows for a page state", () => {
	it("lays the native page over the area only when a page is open", () => {
		expect(browserPanelModel(null).showPage).toBe(false);
		expect(browserPanelModel({ ...page, url: "" }).showPage).toBe(false);
		expect(browserPanelModel(page).showPage).toBe(true);
	});

	it("tells the agent's hold from the person's", () => {
		expect(browserPanelModel({ ...page, agentActive: true }).agent).toBe(true);
		const taken = browserPanelModel({ ...page, agentActive: true, userControl: true });
		expect(taken.agent).toBe(false);
		expect(taken.user).toBe(true);
	});
});
