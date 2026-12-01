import { expect, it } from "vitest";
import { webUrlOrNull } from "./web-url";

it("keeps http(s) links and drops every other scheme", () => {
	expect(webUrlOrNull("https://ci.example/run/1")).toBe(
		"https://ci.example/run/1",
	);
	expect(webUrlOrNull("http://ci.example/")).toBe("http://ci.example/");
	for (const hostile of [
		"javascript:alert(1)",
		" JaVaScRiPt:alert(1)",
		"java\nscript:alert(1)",
		"data:text/html,<script>alert(1)</script>",
		"vbscript:x",
		"blob:https://ytimesy.com/x",
		"file:///etc/passwd",
		"//evil.example",
		"not a url",
		"",
		null,
		undefined,
		`https://x.example/${"a".repeat(3000)}`,
	])
		expect(webUrlOrNull(hostile)).toBeNull();
});
