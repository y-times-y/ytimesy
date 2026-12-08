import { describe, expect, it } from "vitest";
import {
	BROWSER_PARTITION,
	browserPermissionGranted,
	browserWebPreferences,
	navigationBlockedAsApp,
	requestVerdict,
} from "./security.ts";

const verdict = (
	url: string,
	over: Partial<Parameters<typeof requestVerdict>[0]> = {},
) =>
	requestVerdict({
		url,
		pageUrl: "https://example.com/",
		approved: new Set(),
		isMainFrame: false,
		...over,
	});

describe("the browser page's isolation", () => {
	it("has its own persistent session, no preload and no Node", () => {
		const preferences = browserWebPreferences() as Record<string, unknown>;
		expect(preferences.partition).toBe("persist:ytimesy-browser");
		expect(BROWSER_PARTITION).toBe("persist:ytimesy-browser");
		expect("preload" in preferences).toBe(false);
		expect(preferences).toMatchObject({
			sandbox: true,
			contextIsolation: true,
			nodeIntegration: false,
			nodeIntegrationInSubFrames: false,
			nodeIntegrationInWorker: false,
			webSecurity: true,
			allowRunningInsecureContent: false,
			webviewTag: false,
		});
	});

	it("grants no permission", () => {
		for (const permission of [
			"media",
			"geolocation",
			"notifications",
			"clipboard-read",
			"clipboard-sanitized-write",
			"fullscreen",
			"usb",
			"hid",
			"serial",
			"midi",
			"camera",
			"microphone",
			"display-capture",
			"persistent-storage",
			"openExternal",
		])
			expect(browserPermissionGranted(permission), permission).toBe(false);
	});

	it("never loads the app's own origin", () => {
		expect(
			navigationBlockedAsApp("https://ytimesy.com/chat", "https://ytimesy.com"),
		).toBe(true);
		expect(
			navigationBlockedAsApp(
				"http://localhost:3000/x",
				"http://localhost:3000",
			),
		).toBe(true);
		expect(
			navigationBlockedAsApp(
				"https://ytimesy.com.evil.example/",
				"https://ytimesy.com",
			),
		).toBe(false);
		expect(
			navigationBlockedAsApp("https://example.com/", "https://ytimesy.com"),
		).toBe(false);
	});
});

describe("each request of a page", () => {
	it("lets a page load its public resources", () => {
		expect(verdict("https://cdn.example.com/app.js")).toBe("allow");
		expect(verdict("data:image/png;base64,AAAA")).toBe("allow");
		expect(verdict("blob:https://example.com/abc")).toBe("allow");
		expect(verdict("wss://example.com/socket")).toBe("allow");
	});

	it("cancels every other scheme", () => {
		for (const url of [
			"file:///etc/passwd",
			"chrome://gpu",
			"devtools://devtools/bundled/inspector.html",
			"chrome-extension://abc/x.js",
			"ftp://example.com/",
			"view-source:https://example.com/",
		])
			expect(verdict(url), url).toBe("cancel");
	});

	it("cancels metadata and link-local targets, even for pages on this computer", () => {
		for (const pageUrl of ["https://example.com/", "http://localhost:3000/"])
			for (const url of [
				"http://169.254.169.254/latest/meta-data/",
				"http://metadata.google.internal/",
				"http://[fe80::1]/",
			])
				expect(verdict(url, { pageUrl }), `${pageUrl} -> ${url}`).toBe(
					"cancel",
				);
	});

	it("cancels a public name that resolves inside", () => {
		expect(
			verdict("https://rebind.example.com/", { resolved: ["169.254.169.254"] }),
		).toBe("cancel");
		expect(
			verdict("https://rebind.example.com/", {
				resolved: ["93.184.216.34", "10.0.0.5"],
				pageUrl: "https://example.com/",
			}),
		).toBe("cancel");
	});

	it("keeps a public page away from this computer and the private network", () => {
		for (const url of [
			"http://localhost:3000/api/secret",
			"http://127.0.0.1:5432/",
			"http://192.168.1.10/",
			"http://10.0.0.5/admin",
		])
			expect(verdict(url, { pageUrl: "https://evil.example/" }), url).toBe(
				"cancel",
			);
	});

	it("lets a page on this computer use its own server and approved private hosts only", () => {
		const pageUrl = "http://localhost:3000/";
		expect(verdict("http://localhost:3000/api", { pageUrl })).toBe("allow");
		expect(verdict("http://127.0.0.1:4000/", { pageUrl })).toBe("allow");
		expect(verdict("http://192.168.1.10/", { pageUrl })).toBe("cancel");
		expect(
			verdict("http://192.168.1.10/", {
				pageUrl,
				approved: new Set(["192.168.1.10"]),
			}),
		).toBe("allow");
	});

	it("lets a main-frame navigation through once it was sorted and asked about", () => {
		expect(
			verdict("http://192.168.1.10/", { isMainFrame: true, pageUrl: "" }),
		).toBe("allow");
		expect(
			verdict("http://169.254.169.254/", { isMainFrame: true, pageUrl: "" }),
		).toBe("cancel");
	});

	it("cancels credentials in a request address", () => {
		expect(verdict("https://user:pw@example.com/")).toBe("cancel");
	});
});
