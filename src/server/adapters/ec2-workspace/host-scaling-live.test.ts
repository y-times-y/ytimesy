import { describe, expect, it } from "vitest";
import { LOAD_USER_PREFIX, TEST_ACCOUNT_ID } from "#/domain/test-account";
import { UNSAVED_EC2_CHATS_SQL } from "./host-scaling-live";

describe("which EC2 chats must be saved before the host is turned off", () => {
	it("leaves out the test account and the load users: they hold no work worth keeping and read-only tokens cannot save", () => {
		expect(UNSAVED_EC2_CHATS_SQL).toContain(
			`r.user_id <> '${TEST_ACCOUNT_ID}'`,
		);
		expect(UNSAVED_EC2_CHATS_SQL).toContain(
			`r.user_id not like '${LOAD_USER_PREFIX}%'`,
		);
	});

	it("still covers every other root chat on EC2, and counts a chat saved only when newer than every write on its machine", () => {
		expect(UNSAVED_EC2_CHATS_SQL).toContain("machine_provider='ec2'");
		expect(UNSAVED_EC2_CHATS_SQL).toContain("parent_session_id is null");
		expect(UNSAVED_EC2_CHATS_SQL).toContain("ec2_wip_saved_at is null");
		expect(UNSAVED_EC2_CHATS_SQL).toContain("max(c.updated_at)");
	});
});
