import { describe, expect, it } from "vitest";
import {
	customizeDeepLink,
	customizePrefillFromSearch,
} from "../../../src/domain/open-customize.ts";
import {
	allowedAppOrigin,
	appOriginFrom,
	classifyNavigation,
	deepLinkTarget,
} from "./navigation.ts";

const APP = "https://ytimesy.com";

describe("classifyNavigation", () => {
	it("keeps ytimesy and sign-in pages in the window", () => {
		expect(classifyNavigation("https://ytimesy.com/?chat=1", APP)).toBe("app");
		expect(
			classifyNavigation("https://github.com/login/oauth/authorize?x=1", APP),
		).toBe("sign-in");
		expect(
			classifyNavigation(
				"https://github.com/apps/ytimesy/installations/new",
				APP,
			),
		).toBe("sign-in");
		expect(
			classifyNavigation("https://accounts.google.com/o/oauth2", APP),
		).toBe("sign-in");
	});

	it("opens GitHub's other pages (a repository, a pull request) in the browser", () => {
		expect(
			classifyNavigation("https://github.com/y-times-y/ytimesy/pull/75", APP),
		).toBe("external");
		expect(classifyNavigation("https://github.com/acme", APP)).toBe("external");
		expect(classifyNavigation("https://github.com/loginx", APP)).toBe(
			"external",
		);
		expect(
			classifyNavigation("https://github.com/sessions/two-factor/app", APP),
		).toBe("sign-in");
		expect(
			classifyNavigation("https://github.com/settings/installations/42", APP),
		).toBe("sign-in");
	});

	it("lets a packaged app show only ytimesy or this computer", () => {
		expect(allowedAppOrigin("https://evil.example", true)).toBe(false);
		expect(allowedAppOrigin("https://ytimesy.com.evil.example", true)).toBe(
			false,
		);
		expect(allowedAppOrigin("https://staging.ytimesy.com", true)).toBe(true);
		expect(allowedAppOrigin("http://127.0.0.1:5199", true)).toBe(true);
		expect(allowedAppOrigin("https://evil.example", false)).toBe(true);
	});

	it("sends the rest of the web and mail to the user's own apps", () => {
		expect(classifyNavigation("https://docs.ytimesy.com/", APP)).toBe(
			"external",
		);
		expect(classifyNavigation("https://gist.github.com/x", APP)).toBe(
			"external",
		);
		expect(classifyNavigation("http://github.com/login", APP)).toBe("external");
		expect(classifyNavigation("https://ytimesy.com.evil.test/", APP)).toBe(
			"external",
		);
		expect(classifyNavigation("mailto:support@ytimesy.com", APP)).toBe(
			"external",
		);
	});

	it("opens nothing else", () => {
		expect(classifyNavigation("file:///etc/passwd", APP)).toBe("block");
		expect(classifyNavigation("javascript:alert(1)", APP)).toBe("block");
		expect(classifyNavigation("not a url", APP)).toBe("block");
	});
});

describe("deep links", () => {
	it("open home and project pages only", () => {
		expect(
			deepLinkTarget("ytimesy://open/api/auth/desktop/exchange", APP),
		).toBeNull();
		expect(deepLinkTarget("ytimesy://open/auth/sign-in", APP)).toBeNull();
		expect(deepLinkTarget("ytimesy://open/projects/p1", APP)).toBe(
			"https://ytimesy.com/projects/p1",
		);
	});
});

describe("appOriginFrom", () => {
	it("takes https anywhere and http only on this machine", () => {
		expect(appOriginFrom("https://preview.ytimesy.com/path")).toBe(
			"https://preview.ytimesy.com",
		);
		expect(appOriginFrom("http://localhost:3000")).toBe(
			"http://localhost:3000",
		);
		expect(appOriginFrom("http://example.com")).toBeNull();
		expect(appOriginFrom("file:///x")).toBeNull();
		expect(appOriginFrom("")).toBeNull();
		expect(appOriginFrom(undefined)).toBeNull();
	});
});

describe("deepLinkTarget", () => {
	it("maps ytimesy:// links onto the app's own pages", () => {
		expect(deepLinkTarget("ytimesy://open/?project=p&chat=c", APP)).toBe(
			"https://ytimesy.com/?project=p&chat=c",
		);
		expect(deepLinkTarget("ytimesy://open/projects/p", APP)).toBe(
			"https://ytimesy.com/projects/p",
		);
		expect(deepLinkTarget("ytimesy://open", APP)).toBe("https://ytimesy.com/");
	});

	it("opens a chat's Open Customize link on Settings, Mods with the request", () => {
		const request = "Make the sidebar compact & blue #1";
		const target = deepLinkTarget(customizeDeepLink(request), APP);
		expect(target?.startsWith("https://ytimesy.com/?settings=mods&")).toBe(
			true,
		);
		expect(customizePrefillFromSearch(new URL(target ?? "").search)).toBe(
			request,
		);
	});

	it("never leaves the app's origin", () => {
		// `//host` would be another site: refused, not opened.
		expect(deepLinkTarget("ytimesy://open//evil.test/x", APP)).toBeNull();
		expect(deepLinkTarget("https://ytimesy.com/", APP)).toBeNull();
	});
});
