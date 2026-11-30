import { expect, it } from "vitest";
import { reconnectingNoticeFor } from "./reconnecting-notice";

it("never offers a Reload of its own: the new-version card owns that", () => {
	expect(reconnectingNoticeFor({ kind: "update" })).toBeNull();
	expect(reconnectingNoticeFor(null)).toBeNull();
	expect(reconnectingNoticeFor({ kind: "offline" })).toEqual({
		kind: "offline",
	});
});
