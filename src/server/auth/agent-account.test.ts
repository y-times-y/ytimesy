import { beforeEach, expect, it, vi } from "vitest";
import { CodexReconnectRequired } from "#/domain/api-turn-failure";
import { database } from "../adapters/database";
import { loadVerifiedAgentAccount } from "./agent-account";
import { codexExternalTokens } from "./codex-managed-auth";

vi.mock("../adapters/database", () => ({ database: vi.fn() }));
vi.mock("./codex-managed-auth", () => ({ codexExternalTokens: vi.fn() }));

type Row = {
	status: string;
	encrypted_codex_auth: string | null;
	plan_type: string | null;
	email: string | null;
	message: string | null;
};

const connected: Row = {
	status: "connected",
	encrypted_codex_auth: "sealed",
	plan_type: "plus",
	email: "a@b.c",
	message: null,
};
const expired: Row = {
	...connected,
	status: "expired",
	message: "Your Codex login expired or was revoked. Reconnect Codex.",
};

function rows(...reads: Row[]) {
	const query = vi.fn();
	for (const row of reads) query.mockResolvedValueOnce({ rows: [row] });
	vi.mocked(database).mockReturnValue({ query } as never);
}

beforeEach(() => vi.resetAllMocks());

it("shows expired when the stored login is rejected while it is checked", async () => {
	rows(connected, expired);
	vi.mocked(codexExternalTokens).mockRejectedValue(
		new CodexReconnectRequired(),
	);
	expect(await loadVerifiedAgentAccount("u")).toEqual({
		status: "expired",
		message: expired.message,
	});
});

it("keeps showing connected when the check works", async () => {
	rows(connected);
	vi.mocked(codexExternalTokens).mockResolvedValue({
		accessToken: "t",
		chatgptAccountId: "a",
	});
	expect((await loadVerifiedAgentAccount("u")).status).toBe("connected");
});

it("keeps showing connected when the check fails for a transient reason", async () => {
	rows(connected);
	vi.mocked(codexExternalTokens).mockRejectedValue(new Error("unavailable"));
	expect((await loadVerifiedAgentAccount("u")).status).toBe("connected");
});

it("does not check a login that is not connected", async () => {
	rows({ ...connected, status: "disconnected" });
	expect(await loadVerifiedAgentAccount("u")).toEqual({
		status: "disconnected",
	});
	expect(codexExternalTokens).not.toHaveBeenCalled();
});
