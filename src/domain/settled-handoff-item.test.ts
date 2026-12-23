import { expect, it } from "vitest";
import {
	pullRequestHandoffItemId,
	settledHandoffItem,
} from "./pull-request-handoff-item";

const pull = {
	number: 3,
	url: "https://github.com/owner/app/pull/3",
	draft: true,
	created: true,
};
const failure =
	"Changes in owner/docs are committed in this chat but were not pushed: Non-fast-forward";

it("a finished handoff keeps the pull request's link when another repository was refused", () => {
	expect(settledHandoffItem("t", pull, failure)).toMatchObject({
		message: `Opened draft PR #3. ${failure}`,
		pullRequest: { state: "opened", url: pull.url },
	});
	expect(settledHandoffItem("t", pull, undefined)?.message).toBe(
		"Opened draft PR #3",
	);
	expect(settledHandoffItem("t", undefined, failure)).toEqual({
		kind: "notice",
		id: pullRequestHandoffItemId("t"),
		message: failure,
	});
	expect(settledHandoffItem("t", undefined, undefined)).toBeNull();
});
