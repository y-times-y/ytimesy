import { expect, it } from "vitest";
import { appWindows, isCaptureHost, markCaptureHost } from "./capture-host.ts";

it("a hidden window holding a watched page is never one of the app's windows", () => {
	const main = { id: 1 };
	const host = { id: 2 };
	markCaptureHost(host);
	expect(isCaptureHost(host)).toBe(true);
	expect(isCaptureHost(main)).toBe(false);
	expect(appWindows([host, main])).toEqual([main]);
	expect(appWindows([host])[0]).toBeUndefined();
});
