import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { REFUSED_BY_PROVIDER_MESSAGE } from "#/domain/api-turn-failure";
import { SessionItemId } from "#/domain/ids";
import { rejectedKeyWayOn } from "./rejected-key";
import { SessionTimeline } from "./session-timeline";

const rejected = {
	itemId: "t1:error",
	connectionId: "c1",
	label: "DeepSeek",
	replaced: false,
	next: {
		harnessId: "api",
		modelId: "claude-code/claude-opus-5-6",
		label: "Claude Opus 5.6",
	},
} as const;
const actions = {
	disabled: false,
	onReplace: () => {},
	onRetry: () => {},
	onContinue: () => {},
};
const row = (wayOn?: ReturnType<typeof rejectedKeyWayOn>) =>
	renderToStaticMarkup(
		<SessionTimeline
			items={[
				{ kind: "userMessage", id: SessionItemId("u1"), text: "Hello" },
				{
					kind: "error",
					id: SessionItemId("t1:error"),
					message: REFUSED_BY_PROVIDER_MESSAGE,
				},
			]}
			turnStatus="failed"
			wayOn={wayOn}
		/>,
	);

it("names the key and offers a new one, or the plan", () => {
	const html = row(rejectedKeyWayOn(rejected, actions));
	expect(html).toContain("DeepSeek rejected your API key.");
	expect(html).toContain("Replace key");
	expect(html).toContain("Continue on Claude Opus 5.6");
});

it("offers only a new key without a plan, and a retry once it was replaced", () => {
	const alone = row(rejectedKeyWayOn({ ...rejected, next: null }, actions));
	expect(alone).toContain("Replace key");
	expect(alone).not.toContain("Continue on");
	const replaced = row(
		rejectedKeyWayOn({ ...rejected, replaced: true }, actions),
	);
	expect(replaced).toContain("Try again");
	expect(replaced).not.toContain("Replace key");
});

it("keeps the stored sentence where nobody can act", () => {
	expect(row()).toContain("Your API key was rejected.");
});
