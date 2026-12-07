import { expect, it } from "vitest";
import {
	isLoadUserId,
	loadFreestyleRefusal,
	isTestAccountId,
	isTestAddress,
	loadUserEmail,
	loadUserId,
	normalizeCaller,
	signedSessionCookie,
	TEST_ACCOUNT_EMAIL,
	TEST_ACCOUNT_ID,
} from "./test-account";

it("recognises only the reserved id and the .test domain", () => {
	expect(isTestAccountId(TEST_ACCOUNT_ID)).toBe(true);
	expect(isTestAccountId("someone-else")).toBe(false);
	expect(isTestAddress(TEST_ACCOUNT_EMAIL)).toBe(true);
	expect(isTestAddress("real@example.com")).toBe(false);
});
it("accepts thread ids as callers and rejects junk", () => {
	expect(
		normalizeCaller("6257ce66-4363-4862-a77b-e8226732f9e2"),
	).not.toBeNull();
	expect(normalizeCaller("")).toBeNull();
	expect(normalizeCaller("a\nb")).toBeNull();
	expect(normalizeCaller("x".repeat(500))).toBeNull();
});
it("uses the plain cookie name over http", () => {
	expect(signedSessionCookie("t", "s", false).name).toBe(
		"better-auth.session_token",
	);
});

it("names load users by a fixed prefix and a number, and treats them as test accounts", () => {
	expect(loadUserId(1)).toBe("ytimesy-load-001");
	expect(loadUserId(900)).toBe("ytimesy-load-900");
	expect(() => loadUserId(0)).toThrow();
	expect(() => loadUserId(901)).toThrow();
	expect(() => loadUserId(1.5)).toThrow();
	expect(isLoadUserId("ytimesy-load-042")).toBe(true);
	for (const id of [
		"ytimesy-load-000",
		"ytimesy-load-901",
		"ytimesy-load-1",
		"ytimesy-load-0001",
		"ytimesy-loader-001",
		"x-ytimesy-load-001",
		"",
		null,
		undefined,
	])
		expect(isLoadUserId(id), String(id)).toBe(false);
	expect(isTestAccountId("ytimesy-load-007")).toBe(true);
	expect(isTestAccountId(TEST_ACCOUNT_ID)).toBe(true);
	expect(isTestAccountId("ytimesy-load-999")).toBe(false);
	// Their address is on the reserved .test domain: mail to it is never sent.
	expect(isTestAddress(loadUserEmail(7))).toBe(true);
});

it("refuses a Freestyle machine for the load users only, and only while the setting is on", () => {
	expect(loadFreestyleRefusal("ytimesy-load-042", "on")).toBe(true);
	expect(loadFreestyleRefusal("ytimesy-load-042", " ON ")).toBe(true);
	expect(loadFreestyleRefusal("ytimesy-load-042", "off")).toBe(false);
	expect(loadFreestyleRefusal("ytimesy-load-042", undefined)).toBe(false);
	// Real users and the test account are never refused, whatever the setting.
	expect(loadFreestyleRefusal("a-real-user", "on")).toBe(false);
	expect(loadFreestyleRefusal(TEST_ACCOUNT_ID, "on")).toBe(false);
	expect(loadFreestyleRefusal(null, "on")).toBe(false);
});
