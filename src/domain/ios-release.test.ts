import { expect, it } from "vitest";
import { IOS_APP_URL, TESTFLIGHT_URL } from "./ios-release";

it("the links are Apple's pages, which open by themselves on an iPhone", () => {
	// An itms-beta:// link says "address is invalid" without TestFlight.
	expect(IOS_APP_URL).toMatch(/^https:\/\/testflight\.apple\.com\/join\/\w+$/);
	expect(TESTFLIGHT_URL).toBe(
		"https://apps.apple.com/app/testflight/id899247664",
	);
});
