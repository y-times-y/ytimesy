import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import type { RemoteAccessEntry } from "#/domain/desktop-bridge";
import { RemoteAccessList } from "./remote-access-section";

const entry = (over: Partial<RemoteAccessEntry> = {}): RemoteAccessEntry => ({
	id: "viewer-abc123",
	label: "Chrome on Mac",
	until: Date.UTC(2027, 0, 11),
	scopes: ["read", "chat"],
	lastUsed: Date.UTC(2026, 11, 12, 18, 30),
	...over,
});

const render = (entries: readonly RemoteAccessEntry[] | null) =>
	renderToStaticMarkup(
		<RemoteAccessList
			entries={entries}
			busy={false}
			onScope={() => undefined}
			onRevoke={() => undefined}
		/>,
	);

it("lists each allowed browser with its last use, a switch per risky scope, and Revoke", () => {
	const html = render([entry({ scopes: ["read", "chat", "terminal"] })]);
	expect(html).toContain("Chrome on Mac");
	expect(html).toContain("Last used");
	expect(html).toContain('data-remote-browser="viewer-abc123"');
	for (const label of ["Edit files", "Terminal", "Control browser"])
		expect(html).toContain(`aria-label="${label} for Chrome on Mac"`);
	// Terminal is on, the others off.
	expect(html).toMatch(
		/aria-label="Terminal for Chrome on Mac"[^>]*data-state="checked"|data-state="checked"[^>]*aria-label="Terminal for Chrome on Mac"/,
	);
	expect(html).toMatch(
		/aria-label="Edit files for Chrome on Mac"[^>]*data-state="unchecked"|data-state="unchecked"[^>]*aria-label="Edit files for Chrome on Mac"/,
	);
	expect(html).toContain(">Revoke<");
});

it("says plainly when no browser is allowed", () => {
	expect(render([])).toContain("No browsers yet.");
});

it("shows nothing it does not know yet", () => {
	expect(render(null)).not.toContain("No browsers yet.");
});
