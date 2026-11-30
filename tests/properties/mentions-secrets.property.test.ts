// Property tests for file chips, @mention lists and runtime-secret redaction.
//
// Fix commits: ab8b491a (chat answers no longer make folders clickable),
// 259fa0ca (never offer the agent you are writing to as an @mention),
// b019a861 (redact common encodings of runtime secrets).
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
	MAIN_MENTION_ID,
	mentionAgents,
} from "../../src/domain/agent-mentions";
import { REDACTED, redactSecretValues } from "../../src/domain/project-secret";
import {
	fileReferenceLabel,
	workspaceFileMention,
	workspaceFileReference,
} from "../../src/domain/workspace-file-mention";
import { propertyOptions } from "./support";

const word = fc.stringMatching(/^[a-z][a-z0-9_-]{0,7}$/);

// ab8b491a: a chip opens a file, so text that is not a file never gets one.
describe("file chips (ab8b491a)", () => {
	it("a folder (trailing slash), URL, fragment, glob or text with spaces never yields a file", () => {
		fc.assert(
			fc.property(fc.array(word, { minLength: 1, maxLength: 4 }), (parts) => {
				const path = parts.join("/");
				expect(workspaceFileMention(`${path}/`)).toBeNull();
				// A folder named like a file ("dist.js/") is still a folder.
				expect(workspaceFileMention(`${path}.ts/`)).toBeNull();
				expect(workspaceFileMention(`https://${path}.test/a.ts`)).toBeNull();
				expect(workspaceFileMention(`#${path}`)).toBeNull();
				expect(workspaceFileMention(`${path}/*.ts`)).toBeNull();
				expect(workspaceFileMention(`${path} x`)).toBeNull();
			}),
			propertyOptions(),
		);
	});

	it("a path to a known source file is recognised exactly, with or without line numbers", () => {
		fc.assert(
			fc.property(
				fc.array(word, { minLength: 1, maxLength: 3 }),
				word,
				fc.constantFrom("ts", "tsx", "md", "json", "py", "css", "yml"),
				fc.option(fc.integer({ min: 1, max: 9999 }), { nil: undefined }),
				(dirs, name, ext, line) => {
					const path = [...dirs, `${name}.${ext}`].join("/");
					expect(workspaceFileMention(path)).toBe(path);
					if (line !== undefined) {
						expect(workspaceFileReference(`${path}:${line}`)).toEqual({
							path,
							lines: String(line),
						});
					}
				},
			),
			propertyOptions(),
		);
	});

	// BUG (found by this property, not fixed here): a bare file name with a line
	// range, "README.md:12", gets no chip because the URL-scheme check
	// (/^[a-z][a-z0-9+.-]*:/i) reads "README.md:" as a scheme; "docs/README.md:12"
	// works. it.fails keeps the suite green and turns red once it is fixed.
	it.fails("BUG: a bare file name with a line range is a file reference", () => {
		fc.assert(
			fc.property(
				word,
				fc.constantFrom("ts", "md", "json"),
				fc.integer({ min: 1, max: 999 }),
				(name, ext, line) => {
					expect(workspaceFileReference(`${name}.${ext}:${line}`)).toEqual({
						path: `${name}.${ext}`,
						lines: String(line),
					});
				},
			),
			propertyOptions(),
		);
	});

	it("whatever it accepts is a path without spaces or a trailing slash, and its label keeps the file name", () => {
		fc.assert(
			fc.property(fc.string({ maxLength: 30 }), (text) => {
				const reference = workspaceFileReference(text);
				if (reference === null) return;
				expect(reference.path).not.toMatch(/\s/);
				expect(reference.path.endsWith("/")).toBe(false);
				const label = fileReferenceLabel(reference);
				expect(label.startsWith(reference.path.split("/").at(-1) ?? "")).toBe(
					true,
				);
			}),
			propertyOptions({ numRuns: 300 }),
		);
	});
});

// 259fa0ca: the composer's mention list never contains the agent being written to.
describe("mention lists (259fa0ca)", () => {
	const helper = fc.record({
		name: word,
		task: fc.string({ maxLength: 8 }),
		icon: fc.constant("icon"),
		color: fc.constant("#000000"),
	});
	it("never includes self; Main is first unless self; the rest keep their start order", () => {
		fc.assert(
			fc.property(
				fc.uniqueArray(fc.tuple(fc.uuid(), helper), {
					selector: ([id]) => id,
					maxLength: 6,
				}),
				fc.nat(8),
				(entries, pick) => {
					const identities = new Map(entries);
					const ids = [MAIN_MENTION_ID, ...entries.map(([id]) => id)];
					const self = ids[pick % ids.length] as string;
					const agents = mentionAgents(identities as never, self);
					expect(agents.map((a) => a.id)).not.toContain(self);
					expect(agents.map((a) => a.id)).toEqual(
						ids.filter((id) => id !== self),
					);
				},
			),
			propertyOptions(),
		);
	});
});

// b019a861: a runtime secret never survives redaction in its common encodings.
describe("runtime secret redaction (b019a861)", () => {
	const secret = fc.stringMatching(/^[A-Za-z0-9]{12,24}$/);
	const prose = fc.stringMatching(/^[a-z ]{0,20}$/);
	const forms = (s: string) => {
		const bytes = Buffer.from(s);
		return [
			s,
			encodeURIComponent(s),
			bytes.toString("hex"),
			bytes.toString("base64"),
			bytes.toString("base64").replace(/=+$/, ""),
			bytes.toString("base64url"),
		];
	};

	it("removes the value and its hex, base64 and URL forms, in nested values", () => {
		fc.assert(
			fc.property(secret, prose, prose, (s, before, after) => {
				for (const form of forms(s)) {
					const input = {
						a: `${before} ${form} ${after}`,
						b: [`x=${form}`],
						n: 3,
					};
					const out = redactSecretValues(input, [s]);
					expect(JSON.stringify(out)).not.toContain(form);
					expect(out.n).toBe(3);
				}
			}),
			propertyOptions(),
		);
	});

	it("is idempotent and leaves text without the secret unchanged", () => {
		fc.assert(
			fc.property(secret, prose, (s, text) => {
				const once = redactSecretValues(`${text} ${s}`, [s]);
				expect(redactSecretValues(once, [s])).toBe(once);
				expect(once).toContain(REDACTED);
				const clean = text.replaceAll(s, "");
				expect(redactSecretValues(clean, [s])).toBe(clean);
			}),
			propertyOptions(),
		);
		expect(it).toBeDefined();
	});
});
