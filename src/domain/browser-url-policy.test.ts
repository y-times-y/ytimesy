import { describe, expect, it } from "vitest";
import {
	browserUrlVerdict,
	classifyAddress,
	classifyHost,
	redactedUrl,
} from "./browser-url-policy";

const verdict = (url: string, approved: string[] = []) =>
	browserUrlVerdict(url, new Set(approved)).verdict;

describe("the built-in browser's address policy", () => {
	it("opens public pages and this computer's dev servers", () => {
		for (const url of [
			"https://example.com/docs?q=1",
			"http://localhost:3000/",
			"http://127.0.0.1:5173/app",
			"http://[::1]:8080/",
			"http://app.localhost:3000/",
			"http://127.1.2.3/",
			"https://8.8.8.8/",
		])
			expect(verdict(url), url).toBe("allow");
	});

	it("blocks every scheme but http and https", () => {
		for (const url of [
			"file:///etc/passwd",
			"chrome://settings",
			"devtools://devtools/bundled/inspector.html",
			"javascript:alert(1)",
			"data:text/html,<b>x</b>",
			"blob:https://example.com/abc",
			"ftp://example.com/",
			"view-source:https://example.com/",
			"about:blank",
			"ws://localhost:3000/",
		])
			expect(verdict(url), url).toBe("block");
	});

	it("blocks credentials in the address", () => {
		expect(verdict("https://user:pass@example.com/")).toBe("block");
		expect(verdict("http://user@localhost:3000/")).toBe("block");
	});

	it("blocks link-local and metadata addresses and names, however written", () => {
		for (const url of [
			"http://169.254.169.254/latest/meta-data/",
			"http://169.254.1.1/",
			"http://[fe80::1]/",
			"http://[fd00:ec2::254]/",
			"http://metadata.google.internal/computeMetadata/v1/",
			"http://metadata/",
			"http://100.100.100.200/",
			// numeric spellings of 169.254.169.254
			"http://2852039166/",
			"http://0xa9fea9fe/",
			"http://0251.0376.0251.0376/",
			// mapped IPv6 of a blocked address
			"http://[::ffff:169.254.169.254]/",
			"http://0.0.0.0/",
			"http://[::]/",
			"http://224.0.0.1/",
		])
			expect(verdict(url), url).toBe("block");
	});

	it("asks once per host for the private network", () => {
		for (const url of [
			"http://10.0.0.5/",
			"http://172.16.4.4:8080/",
			"http://192.168.1.10/admin",
			"http://100.64.1.1/",
			"http://[fd12:3456::1]/",
			"http://printer/",
			"http://nas.local/",
			"http://wiki.internal/",
			"http://[::ffff:192.168.0.1]/",
		])
			expect(verdict(url), url).toBe("ask");
		expect(verdict("http://192.168.1.10/admin", ["192.168.1.10"])).toBe(
			"allow",
		);
		// An approval is for that host only.
		expect(verdict("http://192.168.1.11/", ["192.168.1.10"])).toBe("ask");
		// An approval never unblocks link-local.
		expect(verdict("http://169.254.169.254/", ["169.254.169.254"])).toBe(
			"block",
		);
	});

	it("does not mistake near-misses for the private ranges", () => {
		expect(classifyAddress("172.32.0.1")).toBe("public");
		expect(classifyAddress("172.15.0.1")).toBe("public");
		expect(classifyAddress("100.128.0.1")).toBe("public");
		expect(classifyAddress("11.0.0.1")).toBe("public");
		expect(classifyHost("example.com")).toBe("public");
		expect(classifyHost("localhost.evil.com")).toBe("public");
	});

	it("refuses malformed and over-long addresses", () => {
		expect(verdict("not a url")).toBe("block");
		expect(verdict(`https://example.com/${"a".repeat(3000)}`)).toBe("block");
	});

	it("keeps credentials, query and fragment out of what is logged", () => {
		expect(redactedUrl("https://u:p@example.com/a?token=1#x")).toBe(
			"https://example.com/a",
		);
		expect(redactedUrl("nope")).toBe("");
	});
});
