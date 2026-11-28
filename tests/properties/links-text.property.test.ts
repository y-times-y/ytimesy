// Property tests for link, path, redaction and identity rules that past bug
// fixes protect. Each describe cites the fix commit (short sha) and the bug.

import { posix } from "node:path";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { githubCommitIdentity } from "../../src/domain/github-commit-identity";
import {
	chatForIssue,
	githubIssueFromUrl,
	issueChatMessage,
	issueNumberFromChatTitle,
	labelTextColor,
} from "../../src/domain/github-issues";
import { linkLabel } from "../../src/domain/link-label";
import { markdownImageSource } from "../../src/domain/markdown-image";
import { redactSecrets } from "../../src/domain/redact-secrets";
import {
	DEFAULT_RETURN_TO,
	RETURN_TO_PARAM,
	returnToForLocation,
	safeReturnTo,
	sanitizedReturnToUrl,
} from "../../src/domain/return-to";
import { propertyOptions } from "./support";

function hasControlOrBackslash(value: string) {
	for (const character of value) {
		const code = character.codePointAt(0) ?? 0;
		if (character === "\\" || code <= 0x1f || (code >= 0x7f && code <= 0x9f))
			return true;
	}
	return false;
}

const segment = fc.stringMatching(/^[a-z0-9_-]{1,6}$/);
const dotSegment = fc.constantFrom("..", ".", "");
const pathPart = fc.oneof(segment, segment, dotSegment);

// 67298419: Markdown images in a file preview resolve the way GitHub does.
// Bug class: a relative image path that climbs out of the repository, or a
// scheme other than http(s), must never become a workspace path.
describe("markdown image sources (67298419)", () => {
	it("a workspace path never escapes the root and is already normalised", () => {
		fc.assert(
			fc.property(
				fc.array(segment, { maxLength: 3 }),
				segment,
				fc.array(pathPart, { minLength: 1, maxLength: 7 }),
				fc.boolean(),
				(dirs, file, parts, rooted) => {
					const markdownPath = [...dirs, `${file}.md`].join("/");
					const src = (rooted ? "/" : "") + parts.join("/");
					const result = markdownImageSource(markdownPath, src);
					if (result === null || result.kind !== "workspace") return;
					const segments = result.path.split("/");
					expect(segments).not.toContain("..");
					expect(segments).not.toContain(".");
					expect(segments).not.toContain("");
					expect(result.path.startsWith("/")).toBe(false);
				},
			),
			propertyOptions(),
		);
	});

	it("agrees with a POSIX reference whenever the path stays inside the root", () => {
		fc.assert(
			fc.property(
				fc.array(segment, { maxLength: 3 }),
				segment,
				fc.array(pathPart, { minLength: 1, maxLength: 7 }),
				fc.boolean(),
				(dirs, file, parts, rootedFlag) => {
					const markdownPath = [...dirs, `${file}.md`].join("/");
					const target = parts.join("/");
					// "//host/x" is protocol-relative (no source): not this property.
					fc.pre(!target.startsWith("//"));
					// A target that starts with an empty part is root-relative too.
					const rooted = rootedFlag || target.startsWith("/");
					const base = rooted ? "/" : dirs.join("/") || ".";
					const joined = rooted
						? posix.normalize(`/${target}`)
						: posix.normalize(`${base}/${target}`);
					// Oracle for "climbs out of the repository": the running depth
					// (folders of the Markdown file, none when root-relative) goes below 0.
					let depth = rooted ? 0 : dirs.length;
					let escapes = false;
					for (const part of target.split("/")) {
						if (part === "..") depth -= 1;
						else if (part !== "." && part !== "") depth += 1;
						if (depth < 0) escapes = true;
					}
					const reference = joined.replace(/^\/+/, "").replace(/\/$/, "");
					const result = markdownImageSource(
						markdownPath,
						rootedFlag && !target.startsWith("/") ? `/${target}` : target,
					);
					if (escapes) {
						expect(result).toBeNull();
						return;
					}
					if (!target || !reference || reference === ".")
						expect(result).toBeNull();
					else expect(result).toEqual({ kind: "workspace", path: reference });
				},
			),
			propertyOptions(),
		);
	});

	it("only http(s) URLs are external; every other scheme has no source", () => {
		fc.assert(
			fc.property(
				fc.constantFrom(
					"javascript",
					"data",
					"file",
					"ftp",
					"vbscript",
					"blob",
				),
				fc.stringMatching(/^[a-z0-9./]{0,12}$/),
				(scheme, rest) => {
					expect(
						markdownImageSource("README.md", `${scheme}:${rest}`),
					).toBeNull();
					expect(markdownImageSource("README.md", `//host/${rest}`)).toBeNull();
				},
			),
			propertyOptions(),
		);
		fc.assert(
			fc.property(
				fc.constantFrom("http", "https", "HTTP", "Https"),
				segment,
				(scheme, host) => {
					const url = `${scheme}://${host}.test/a.png`;
					expect(markdownImageSource("docs/x.md", url)).toEqual({
						kind: "external",
						url,
					});
				},
			),
			propertyOptions(),
		);
	});
});

// 6995358d: link labels. A label that is only a domain hid where the link
// went. Property: the shown text always tells the whole address, never adds a
// scheme, and a label that says something else is never replaced.
describe("link labels (6995358d)", () => {
	const host = fc.stringMatching(/^[a-z][a-z0-9]{0,8}\.(com|org|dev)$/);
	const path = fc.array(segment, { minLength: 1, maxLength: 4 });

	it("a domain-only label becomes the address without scheme or www", () => {
		fc.assert(
			fc.property(host, path, fc.boolean(), (h, p, www) => {
				const href = `https://${www ? "www." : ""}${h}/${p.join("/")}`;
				const out = linkLabel(h, href);
				expect(out).toBe(`${h}/${p.join("/")}`);
				expect(out).not.toMatch(/^https?:/);
			}),
			propertyOptions(),
		);
	});

	it("a label that is not the domain is kept (null), and non-http links get no label", () => {
		fc.assert(
			fc.property(host, path, segment, (h, p, word) => {
				const href = `https://${h}/${p.join("/")}`;
				if (`${word}`.toLowerCase() !== h)
					expect(linkLabel(`see ${word}`, href)).toBeNull();
				expect(linkLabel(h, `javascript:${h}`)).toBeNull();
				expect(linkLabel(h, `mailto:a@${h}`)).toBeNull();
			}),
			propertyOptions(),
		);
	});
});

// db817c13: the return path after sign-in is never an open redirect.
describe("return-to after sign-in (db817c13)", () => {
	const hostile = fc.oneof(
		fc.string({
			unit: fc.constantFrom(..."/\\%:.@?#&=aZ09 \t\n\u0085 ".split("")),
			maxLength: 24,
		}),
		fc.constantFrom(
			"//evil.test",
			"/\\evil.test",
			"/%2f/evil.test",
			"/%5cevil.test",
			"https://evil.test",
			"javascript:alert(1)",
			"/auth/sign-in",
			"/api/x",
			"/%2e%2e//evil.test",
			"///evil.test",
			"/ok?redirectTo=//evil.test",
		),
		fc.webUrl(),
		fc.webPath().map((p) => `/${p}`),
	);

	it("the result is always a same-origin local path", () => {
		fc.assert(
			fc.property(hostile, (value) => {
				const out = safeReturnTo(value);
				expect(out.startsWith("/")).toBe(true);
				expect(out.startsWith("//")).toBe(false);
				expect(hasControlOrBackslash(out)).toBe(false);
				expect(new URL(out, "https://app.test").origin).toBe(
					"https://app.test",
				);
				expect(out === "/auth" || out.startsWith("/auth/")).toBe(false);
				expect(out.startsWith("/api/")).toBe(false);
			}),
			propertyOptions({ numRuns: 300 }),
		);
	});

	it("is idempotent, and every derived URL carries only a safe parameter", () => {
		fc.assert(
			fc.property(hostile, hostile, (value, other) => {
				const once = safeReturnTo(value);
				expect(safeReturnTo(once)).toBe(once);
				const search = `?${RETURN_TO_PARAM}=${encodeURIComponent(other)}`;
				const fixed = sanitizedReturnToUrl("/auth/sign-in", search, "");
				const raw = new URLSearchParams(search).get(RETURN_TO_PARAM);
				if (fixed !== null) {
					const param = new URL(fixed, "https://app.test").searchParams.get(
						RETURN_TO_PARAM,
					);
					if (param !== null) expect(safeReturnTo(param)).toBe(param);
				} else if (raw !== null) expect(safeReturnTo(raw)).toBe(raw);
				const back = returnToForLocation("/auth/sign-in", search);
				expect(safeReturnTo(back)).toBe(back);
				expect(DEFAULT_RETURN_TO).toBe("/");
			}),
			propertyOptions(),
		);
	});
});

// 6aaa0147 / 15706841 / AGENTS.md: a commit identity is never invented. It is
// the account's own email or its own GitHub noreply address, or nothing.
describe("commit identity is never invented (6aaa0147)", () => {
	const login = fc.stringMatching(
		/^[a-zA-Z0-9]([a-zA-Z0-9-]{0,10}[a-zA-Z0-9])?$/,
	);
	it("without an email the identity is exactly id+login@users.noreply.github.com or null", () => {
		fc.assert(
			fc.property(
				fc.oneof(login, fc.string({ maxLength: 12 })),
				fc.option(fc.integer({ min: -5, max: 1_000_000 }), { nil: undefined }),
				fc.option(fc.string({ maxLength: 20 }), { nil: null }),
				(l, id, name) => {
					const out = githubCommitIdentity({ login: l, id, name, email: null });
					if (out === null) return;
					expect(id).toBeGreaterThan(0);
					expect(out.email).toBe(`${id}+${l.trim()}@users.noreply.github.com`);
					expect(out.name).not.toMatch(/[<>\r\n]/);
					expect(out.name.length).toBeGreaterThan(0);
				},
			),
			propertyOptions(),
		);
	});

	it("never fabricates: a missing or invalid login yields null whatever else is set", () => {
		fc.assert(
			fc.property(
				fc.constantFrom(
					null,
					undefined,
					"",
					" ",
					"-a",
					"a-",
					"a b",
					"x".repeat(40),
				),
				fc.integer({ min: 1, max: 99999 }),
				fc.emailAddress(),
				(l, id, email) => {
					expect(githubCommitIdentity({ login: l, id, email })).toBeNull();
				},
			),
			propertyOptions(),
		);
	});
});

// 20f03eff / cb9e5d23: redaction. Property: no generated secret survives, in
// any surrounding text, and redacting twice changes nothing more.
describe("secret redaction (cb9e5d23, 20f03eff)", () => {
	const body = (min: number) =>
		fc.stringMatching(new RegExp(`^[A-Za-z0-9]{${min},30}$`));
	const secret = fc.oneof(
		body(12).map((b) => `sk-${b}`),
		body(12).map((b) => `ghp_${b}`),
		body(12).map((b) => `github_pat_${b}`),
		body(12).map((b) => `xoxb-${b}`),
		fc.stringMatching(/^[0-9A-Z]{16}$/).map((b) => `AKIA${b}`),
		fc.stringMatching(/^[0-9A-Za-z_-]{20,40}$/).map((b) => `AIza${b}`),
		fc.tuple(body(8), body(8), body(8)).map(([a, b, c]) => `eyJ${a}.${b}.${c}`),
		body(12).map((b) => `Bearer ${b}`),
	);
	const prose = fc.stringMatching(/^[a-z ,.]{0,30}$/);

	it("removes every secret from the surrounding text", () => {
		fc.assert(
			fc.property(prose, secret, prose, (before, s, after) => {
				const out = redactSecrets(`${before} ${s} ${after}`, 10_000);
				expect(out).not.toContain(s);
				const token = s.replace(/^Bearer /, "");
				expect(out).not.toContain(token);
			}),
			propertyOptions({ numRuns: 200 }),
		);
	});

	it("keys in query strings and JSON fields lose their values", () => {
		fc.assert(
			fc.property(
				fc.constantFrom(
					"token",
					"secret",
					"password",
					"api_key",
					"access_token",
				),
				body(3),
				(name, value) => {
					// A value that is part of the field name would survive in the name.
					fc.pre(!`${name}[redacted]ok`.includes(value));
					expect(
						redactSecrets(`https://x.test/p?${name}=${value}&ok=1`),
					).not.toContain(value);
					expect(redactSecrets(`{"${name}": "${value}"}`)).not.toContain(value);
				},
			),
			propertyOptions(),
		);
		// Query-only names (an OAuth code, a signature) are redacted in URLs.
		fc.assert(
			fc.property(
				fc.constantFrom("code", "key", "signature", "state", "sig"),
				body(3),
				(name, value) => {
					// A value that is part of the field name would survive in the name.
					fc.pre(!`${name}[redacted]ok`.includes(value));
					expect(
						redactSecrets(`https://x.test/p?${name}=${value}&ok=1`),
					).not.toContain(value);
				},
			),
			propertyOptions(),
		);
	});

	it("is idempotent and respects its length limit", () => {
		fc.assert(
			fc.property(
				prose,
				secret,
				fc.integer({ min: 0, max: 80 }),
				(text, s, limit) => {
					const input = `${text} ${s} ${text}`;
					const full = redactSecrets(input, 10_000);
					expect(redactSecrets(full, 10_000)).toBe(full);
					expect(redactSecrets(input, limit).length).toBeLessThanOrEqual(limit);
				},
			),
			propertyOptions(),
		);
	});
});

// d9f08a68: the chain issue -> chat -> pull request -> branch.
describe("issue and chat links (d9f08a68)", () => {
	const fullName = fc.tuple(segment, segment).map(([o, r]) => `${o}/${r}`);

	it("an issue URL round-trips and a chat title yields the same number", () => {
		fc.assert(
			fc.property(
				fullName,
				fc.integer({ min: 1, max: 999_999 }),
				fc.boolean(),
				(name, n, slash) => {
					const url = `https://github.com/${name}/issues/${n}${slash ? "/" : ""}`;
					expect(githubIssueFromUrl(url)).toEqual({
						fullName: name,
						number: n,
					});
					expect(
						githubIssueFromUrl(`https://evil.test/${name}/issues/${n}`),
					).toBeNull();
					expect(
						githubIssueFromUrl(`https://github.com/${name}/pull/${n}`),
					).toBeNull();
					const message = issueChatMessage({
						fullName: name,
						number: n,
						title: " a\n b ",
						url,
					});
					expect(message).toContain(`#${n}`);
					expect(issueNumberFromChatTitle(`Issue #${n}: anything`)).toBe(n);
					expect(issueNumberFromChatTitle(`my Issue #${n}: x`)).toBeNull();
				},
			),
			propertyOptions(),
		);
	});

	it("the chat for an issue is the pull request's chat first, else the titled chat, else none", () => {
		fc.assert(
			fc.property(
				fc.array(segment, { maxLength: 4 }),
				fc.array(fc.tuple(segment, segment), { maxLength: 4 }),
				fc.option(segment, { nil: undefined }),
				(heads, headChats, titled) => {
					const byHead = new Map(headChats);
					const byIssue = new Map<number, string>(
						titled === undefined ? [] : [[7, titled]],
					);
					const pullRequests = heads.map((head, i) => ({
						number: i + 1,
						state: "open" as const,
						head,
					}));
					const chat = chatForIssue({
						pullRequests,
						byHead,
						byIssue,
						number: 7,
					});
					const viaPull = heads
						.map((h) => byHead.get(h))
						.find((c) => c !== undefined);
					expect(chat).toBe(viaPull ?? titled);
				},
			),
			propertyOptions(),
		);
	});

	it("a label's text colour is always one of the two readable colours", () => {
		fc.assert(
			fc.property(
				fc.oneof(
					fc.stringMatching(/^[0-9a-f]{6}$/),
					fc.string({ maxLength: 8 }),
				),
				(hex) => {
					expect(["#0b0b0b", "#f5f5f5"]).toContain(labelTextColor(hex));
				},
			),
			propertyOptions(),
		);
		expect(it).toBeDefined();
	});
});
