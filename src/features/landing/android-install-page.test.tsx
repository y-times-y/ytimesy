import { existsSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { ANDROID_BUILD, androidApkUrl } from "#/domain/android-release";

vi.mock("@tanstack/react-router", () => ({
	Link: ({ to, children }: { to: string; children: unknown }) => (
		<a href={to}>{children as string}</a>
	),
	createFileRoute: () => (options: unknown) => ({ options }),
}));

import { Route } from "#/routes/download_.android";
import { AndroidInstallPage } from "./android-install-page";

it("the page's button downloads the released file", () => {
	const html = renderToStaticMarkup(<AndroidInstallPage />);
	expect(ANDROID_BUILD).toBeGreaterThan(0);
	expect(html).toContain(`href="${androidApkUrl(ANDROID_BUILD)}"`);
	// A picture of each screen, in the folder the site serves.
	const pictures = [...html.matchAll(/src="(\/landing\/[^"]+)"/g)];
	expect(pictures).toHaveLength(3);
	for (const [, path] of pictures)
		expect(existsSync(`public${path}`)).toBe(true);
});

it("ytimesy.com/download/android opens that page, also for installed apps", () => {
	const options = Route.options as { component?: unknown; server?: unknown };
	expect(options.component).toBe(AndroidInstallPage);
	expect(options.server).toBeUndefined();
});
