import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import {
	UsageChoice,
	usageChoiceDefault,
	usageChoiceText,
} from "./usage-choice";

it("starts on only where analytics is a notice, never where consent comes first", () => {
	expect(usageChoiceDefault("notice")).toBe(true);
	expect(usageChoiceDefault("replay")).toBe(false);
	expect(usageChoiceDefault("analytics")).toBe(false);
});

it("is drawn on the server, hidden outside the desktop app by its class", () => {
	const html = renderToStaticMarkup(
		<UsageChoice tier="analytics" enabled={false} onChange={() => undefined} />,
	);
	// usage-choice.css: shown only under <html data-desktop>, so no jump.
	expect(html).toContain('class="usage-choice');
	expect(html).toContain("Share anonymous usage stats");
	expect(html).toContain("Counts and crash reports.");
	// Not a promise a crash dump cannot keep: it is a memory snapshot.
	expect(html).not.toContain("Never your code");
	expect(html).toContain("memory snapshot");
	expect(html).not.toContain("replay");
});

it("names usage counts only where the switch also turns analytics off", () => {
	expect(usageChoiceText("analytics")).toContain("Usage counts");
	expect(usageChoiceText("replay")).not.toContain("Usage counts");
	expect(usageChoiceText("notice")).not.toContain("Usage counts");
});
