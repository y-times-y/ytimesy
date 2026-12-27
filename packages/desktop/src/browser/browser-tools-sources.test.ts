import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const PACKAGE = path.join(
	path.dirname(fileURLToPath(import.meta.url)),
	"..",
	"..",
);
const ROOT = path.join(PACKAGE, "browser-tools");

function goFiles(dir: string): string[] {
	return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
		const full = path.join(dir, entry.name);
		if (entry.isDirectory()) return entry.name === "build" ? [] : goFiles(full);
		return entry.name.endsWith(".go") ? [full] : [];
	});
}

const sources = goFiles(ROOT).map((file) => ({
	file: path.relative(ROOT, file).replaceAll("\\", "/"),
	text: fs.readFileSync(file, "utf8"),
	test: file.endsWith("_test.go"),
}));
const product = sources.filter((s) => !s.test);

describe("the browser helper has no network surface of its own", () => {
	it("has Go sources to check", () => {
		expect(product.length).toBeGreaterThan(8);
	});

	it("imports net/http in no file (the one WebSocket dial is the vendored client's)", () => {
		expect(
			product.filter((s) => /"net\/http[/"]/.test(s.text)).map((s) => s.file),
		).toEqual(["internal/cdp/cdp.go"]);
	});

	it("has no HTTP client, request, listener, or process spawn", () => {
		const forbidden =
			/http\.(Get|Post|Client|NewRequest|DefaultClient|ListenAndServe)|"os\/exec"|net\.Dial\(|syscall\.Exec/;
		expect(
			product.filter((s) => forbidden.test(s.text)).map((s) => s.file),
		).toEqual([]);
	});

	it("names no analytics, cloud, or account endpoint", () => {
		const forbidden =
			/posthog|telemetry|analytics|browser-use\.com|api\.|fetch\.|oauth|http_get|__daemon|keychain/i;
		expect(
			product.filter((s) => forbidden.test(s.text)).map((s) => s.file),
		).toEqual([]);
	});

	it("never reads browser profile folders or scans ports", () => {
		const forbidden =
			/DevToolsActivePort|Application Support|\.config|9222|BU_CDP_URL|ProfileDirs/;
		expect(
			product.filter((s) => forbidden.test(s.text)).map((s) => s.file),
		).toEqual([]);
	});

	it("depends on the WebSocket and image libraries only", () => {
		const mod = fs.readFileSync(path.join(ROOT, "go.mod"), "utf8");
		const required = [...mod.matchAll(/^\t(\S+) v/gm)].map((m) => m[1]);
		expect(required.sort()).toEqual([
			"github.com/coder/websocket",
			"golang.org/x/image",
		]);
	});

	it("keeps the upstream license and notice next to the sources", () => {
		expect(fs.readFileSync(path.join(ROOT, "LICENSE"), "utf8")).toContain(
			"MIT License",
		);
		const notice = fs.readFileSync(path.join(ROOT, "NOTICE.md"), "utf8");
		expect(notice).toContain("52ecaa20db8b87310342b0357f1c79fde1b79677");
		expect(fs.readFileSync(path.join(ROOT, "build.sh"), "utf8")).toContain(
			"LICENSE NOTICE.md",
		);
	});

	it("is the only place the upstream project is named", () => {
		const names = /ui-harness|ui_harness|UI Harness/i;
		for (const s of sources) expect(names.test(s.text)).toBe(false);
	});
});
