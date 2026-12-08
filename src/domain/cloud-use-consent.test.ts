import { describe, expect, it } from "vitest";
import {
	cloudConsentFlagKey,
	cloudConsentRefused,
	sendRunsInCloud,
} from "./cloud-use-consent";

describe("cloud first-use consent rules", () => {
	it("refuses only a desktop cloud send from an account that has not answered", () => {
		const base = { desktop: true, toCloud: true, answered: false };
		expect(cloudConsentRefused(base)).toBe(true);
		expect(cloudConsentRefused({ ...base, answered: true })).toBe(false);
		expect(cloudConsentRefused({ ...base, toCloud: false })).toBe(false);
		// The web keeps its own first-screen consent.
		expect(cloudConsentRefused({ ...base, desktop: false })).toBe(false);
	});

	it("never counts a computer chat as a cloud send", () => {
		const cloud = { localModel: false, newLocalPlace: false };
		expect(
			sendRunsInCloud({ ...cloud, localModel: true, chatPlace: null }),
		).toBe(false);
		expect(
			sendRunsInCloud({ ...cloud, newLocalPlace: true, chatPlace: null }),
		).toBe(false);
		expect(sendRunsInCloud({ ...cloud, chatPlace: "device" })).toBe(false);
		expect(sendRunsInCloud({ ...cloud, chatPlace: null })).toBe(true);
		expect(sendRunsInCloud({ ...cloud, chatPlace: "cloud" })).toBe(true);
	});

	it("keeps the page flag per account", () => {
		expect(cloudConsentFlagKey("a")).not.toBe(cloudConsentFlagKey("b"));
	});
});
