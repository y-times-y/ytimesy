import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { AgentMarkdown } from "./agent-markdown-renderer";

const render = (text: string, streaming = false) =>
	renderToStaticMarkup(<AgentMarkdown text={text} streaming={streaming} />);

/** Nothing a browser would run: no script element, event attribute, or script-scheme URL. */
function expectInert(rendered: string) {
	// The app's own icons are aria-hidden svg; the sanitiser drops any svg of the model's.
	const html = rendered.replace(
		/<svg [^>]*aria-hidden="true"[^>]*>.*?<\/svg>/gs,
		"",
	);
	expect(html).not.toMatch(/<script/i);
	expect(html).not.toMatch(/<[^>]+\son[a-z]+\s*=/i);
	expect(html).not.toMatch(
		/(href|src|action|formaction|xlink:href)="\s*(javascript|vbscript|data):/i,
	);
	expect(html).not.toMatch(
		/<(iframe|object|embed|form|base|meta|link|style|svg|math)\b/i,
	);
}

const HOSTILE = [
	'<img src=x onerror="alert(1)">',
	"<script>alert(1)</script>",
	"[click](javascript:alert(1))",
	"[click](JaVaScRiPt:alert(1))",
	"[click](&#106;avascript:alert(1))",
	"[click](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)",
	"![x](javascript:alert(1))",
	"![x](data:image/svg+xml,<svg onload=alert(1)>)",
	"<svg><script>alert(1)</script></svg>",
	'<svg onload="alert(1)"></svg>',
	'<iframe srcdoc="<script>alert(1)</script>"></iframe>',
	'<object data="javascript:alert(1)"></object><embed src="x">',
	'<a href="javascript:alert(1)">x</a>',
	'<form action="javascript:alert(1)"><button formaction="javascript:1">x</button></form>',
	'<base href="https://evil.example/">',
	'<meta http-equiv="refresh" content="0;url=javascript:alert(1)">',
	'<style>@import "https://evil.example/x.css"</style>',
	"<details open ontoggle=alert(1)>x</details>",
	'<math><mi xlink:href="javascript:alert(1)">x</mi></math>',
	"```html\n<script>alert(1)</script>\n```",
	"`</script><script>alert(1)</script>`",
	"[x](thread:<img src=x onerror=alert(1)>)",
	'[x](pr:a/b#1" onmouseover="alert(1))',
	"::finished <img src=x onerror=alert(1)>",
	"a\n\n:needs-you: <script>alert(1)</script>",
	"| a |\n|---|\n| <img src=x onerror=alert(1)> |",
	"[__proto__](https://x.example) __proto__ constructor prototype",
];

describe("agent markdown renders hostile input inert", () => {
	for (const input of HOSTILE)
		for (const streaming of [false, true])
			it(`${streaming ? "streaming" : "settled"}: ${input.slice(0, 50).replace(/\n/g, "\\n")}`, () => {
				expectInert(render(input, streaming));
			});

	it("keeps only web links, opened with noopener", () => {
		const html = render("[a](https://example.com) [b](javascript:alert(1))");
		expect(html).toContain('href="https://example.com"');
		expect(html).toContain('rel="noopener noreferrer"');
		expect(html).not.toContain("javascript:");
	});

	it("draws an image as a link or text, never an img from the model's URL", () => {
		expect(render("![x](https://evil.example/pixel.png)")).not.toMatch(/<img/i);
	});

	it("survives a huge input", () => {
		const huge = `${"<img src=x onerror=alert(1)>".repeat(5_000)}\n${"a".repeat(500_000)}`;
		expectInert(render(huge));
	});
});
