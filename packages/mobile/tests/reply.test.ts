import { describe, expect, it } from "vitest";
import { parseArtifact } from "#/domain/artifact";
import { fenceClosed, replyTokens, statusLine } from "@/lib/reply";

describe("a reply on the phone", () => {
	it("draws an event line as a status, without its marker", () => {
		const [first, , second] = replyTokens("::finished build-1 built the site in `index.html`.\nIt goes into the pull request.");
		const status = statusLine(first as never);
		expect(status?.kind).toBe("finished");
		expect(status?.tokens.map((token) => token.raw).join("")).toBe("build-1 built the site in `index.html`.");
		expect(statusLine((second ?? first) as never)?.kind).not.toBe("merged");
	});
	it("knows the short form, and leaves prose alone", () => {
		expect(statusLine(replyTokens(":needs-you: Pick a colour")[0] as never)?.kind).toBe("needs-you");
		expect(statusLine(replyTokens("It finished.")[0] as never)).toBeNull();
	});
	it("reads a card's block, also with its JSON on the fence line", () => {
		const json = '{"type":"table","title":"Hours","columns":["Day","Open"],"rows":[["Mon","7:30"]]}';
		for (const text of [`\`\`\`artifact\n${json}\n\`\`\``, `\`\`\`artifact ${json}\`\`\``]) {
			const block = replyTokens(text).find((token) => token.type === "code");
			expect(block).toMatchObject({ lang: "artifact" });
			expect(parseArtifact((block as { text: string }).text).status).toBe("ready");
		}
	});
	it("waits for a card that is still being written", () => {
		const open = replyTokens('```artifact\n{"type":"table","col')[0]?.raw ?? "";
		expect(fenceClosed(open)).toBe(false);
		expect(fenceClosed("```artifact\n{}\n```")).toBe(true);
	});
});
