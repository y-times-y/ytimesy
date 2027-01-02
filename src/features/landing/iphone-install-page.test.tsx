import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { IOS_APP_URL, TESTFLIGHT_URL } from "#/domain/ios-release";

vi.mock("@tanstack/react-router", () => ({
	Link: ({ to, children }: { to: string; children: unknown }) => (
		<a href={to}>{children as string}</a>
	),
}));

import { IphoneInstallPage } from "./iphone-install-page";

it("TestFlight comes first, then ytimesy", () => {
	const html = renderToStaticMarkup(<IphoneInstallPage />);
	const first = html.indexOf(`href="${TESTFLIGHT_URL}"`);
	const then = html.indexOf(`href="${IOS_APP_URL}"`);
	expect(first).toBeGreaterThan(0);
	expect(then).toBeGreaterThan(first);
	expect(html).toContain("Come back here once TestFlight is installed.");
	expect(html).not.toContain("itms-beta:");
});
