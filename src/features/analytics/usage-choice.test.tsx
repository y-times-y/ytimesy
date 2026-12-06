import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import {
	USAGE_CHOICE_DETAILS,
	UsageChoice,
	usageChoiceText,
} from "./usage-choice";

it("is one plain switch, off until the person turns it on", () => {
	const html = renderToStaticMarkup(
		<UsageChoice enabled={false} onChange={() => undefined} />,
	);
	expect(html).toContain("Share usage and crash reports");
	expect(html).toMatch(/role="switch"[^>]*aria-checked="false"/);
	// Never talks about cloud chats or training.
	expect(html).not.toMatch(/cloud|training/i);
});

it("keeps the memory snapshot caveat and retention in its details", () => {
	// Not a promise a crash dump cannot keep: it is a memory snapshot.
	expect(USAGE_CHOICE_DETAILS).toContain("memory snapshot");
	expect(USAGE_CHOICE_DETAILS).toContain("chat text");
	expect(USAGE_CHOICE_DETAILS).toContain("30 days");
	expect(USAGE_CHOICE_DETAILS).not.toContain("Never your code");
});

it("names usage counts only where the switch also turns analytics off", () => {
	expect(usageChoiceText("analytics")).toContain("Usage counts");
	expect(usageChoiceText("replay")).not.toContain("Usage counts");
	expect(usageChoiceText("notice")).not.toContain("Usage counts");
});
