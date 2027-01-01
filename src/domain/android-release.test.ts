import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { ANDROID_DOWNLOAD_PATH } from "#/features/landing/desktop-download";
import { DownloadPage } from "#/features/landing/download-page";
import { Route } from "../routes/download_.android";
import { ANDROID_BUILD, androidApkUrl } from "./android-release";

vi.mock("#/features/landing/app-preview", () => ({ AppPreview: () => null }));
vi.mock("#/features/landing/landing-page", () => ({
	LandingHeader: () => null,
	SiteFooter: () => null,
}));

it("the download page links the Android app, whose address gives the released file", async () => {
	expect(renderToStaticMarkup(DownloadPage())).toContain(
		`href="${ANDROID_DOWNLOAD_PATH}"`,
	);
	const { GET } = (
		Route.options as never as {
			server: { handlers: { GET: () => Response } };
		}
	).server.handlers;
	const response = GET();
	expect(response.status).toBe(302);
	expect(response.headers.get("location")).toBe(androidApkUrl(ANDROID_BUILD));
	expect(ANDROID_BUILD).toBeGreaterThan(0);
});
