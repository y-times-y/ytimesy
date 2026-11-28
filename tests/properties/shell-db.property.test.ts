// Property tests for shell quoting, private directories and database connect
// failures.
//
// Fix commits: 32eb3521 (fixed /tmp builder directories are private, and
// pre-created ones are refused), 4f2cfa29 (retry connect failures: only a
// failure before any statement ran is safe to repeat).
// The shell properties run real `sh` and are skipped where there is none
// (Windows), the same way the repo's other POSIX tests are.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { isConnectFailure } from "../../src/domain/database-connection-failure";
import {
	posixShellCommand,
	posixShellQuoted,
	privateDirectoryShell,
} from "../../src/domain/posix-command";
import { propertyOptions } from "./support";

const hasShell = process.platform !== "win32";
const shellIt = hasShell ? it : it.skip;
const sh = (script: string) =>
	execFileSync("sh", ["-c", script], { encoding: "utf8" });

describe("shell quoting (32eb3521)", () => {
	shellIt(
		"any argument list survives a real shell unchanged: nothing is split, expanded or run",
		() => {
			fc.assert(
				fc.property(
					fc.array(
						fc.string({
							maxLength: 12,
							unit: fc.constantFrom(
								..."ab '\"$`\\;&|<>*?!#~{}()\n\t$(x)".split(""),
							),
						}),
						{ minLength: 1, maxLength: 4 },
					),
					(args) => {
						// printf prints each argument NUL-separated; a NUL never occurs in the input.
						const out = sh(`printf '%s\\0' ${posixShellCommand(args)}`);
						expect(out.split("\0").slice(0, -1)).toEqual(args);
					},
				),
				propertyOptions({ numRuns: 40 }),
			);
		},
	);

	it("the quoted form is always a single-quoted word", () => {
		fc.assert(
			fc.property(fc.string({ maxLength: 40 }), (value) => {
				const quoted = posixShellQuoted(value);
				expect(quoted.startsWith("'")).toBe(true);
				expect(quoted.endsWith("'")).toBe(true);
				expect(quoted.replaceAll("'\\''", "").slice(1, -1)).not.toContain("'");
			}),
			propertyOptions(),
		);
	});
});

describe("private directories (32eb3521)", () => {
	shellIt(
		"creates a 0700 directory for any name, and refuses a symlink or a file pre-placed at the path",
		() => {
			const root = mkdtempSync(join(tmpdir(), "private-dir-"));
			try {
				fc.assert(
					fc.property(
						fc.stringMatching(/^[a-z][a-z0-9 _-]{0,10}$/),
						fc.constantFrom("fresh", "symlink", "file", "own-dir"),
						(name, setup) => {
							const path = join(root, `${name}-${setup}`);
							if (setup === "symlink") symlinkSync(root, path);
							if (setup === "file") sh(`: > '${path}'`);
							if (setup === "own-dir") mkdirSync(path, { mode: 0o700 });
							const script = privateDirectoryShell(path);
							if (setup === "symlink" || setup === "file") {
								expect(() =>
									execFileSync("sh", ["-c", script], { stdio: "pipe" }),
								).toThrow();
							} else {
								execFileSync("sh", ["-c", script], { stdio: "pipe" });
								expect(statSync(path).mode & 0o777).toBe(0o700);
							}
						},
					),
					propertyOptions({ numRuns: 20 }),
				);
			} finally {
				rmSync(root, { recursive: true, force: true });
			}
		},
	);

	it("the refusal message never carries shell metacharacters of the path", () => {
		fc.assert(
			fc.property(fc.string({ maxLength: 30 }), (path) => {
				const script = privateDirectoryShell(path);
				const message = script.slice(script.indexOf("Refusing to use"));
				const shown = message.slice(
					"Refusing to use ".length,
					message.indexOf(": not a private"),
				);
				expect(shown).not.toMatch(/["$`\\']/);
			}),
			propertyOptions(),
		);
	});
});

describe("database connect failures (4f2cfa29)", () => {
	it("recognises the failures that happen before any statement ran, whatever the surrounding text", () => {
		fc.assert(
			fc.property(
				fc.constantFrom(
					"timeout exceeded when trying to connect",
					"Connection terminated due to connection timeout",
					"sorry, too many clients already",
					"the database system is starting up",
					"the database system is shutting down",
				),
				fc.stringMatching(/^[a-z ]{0,10}$/),
				(message, noise) => {
					expect(
						isConnectFailure(new Error(`${noise} ${message} ${noise}`)),
					).toBe(true);
				},
			),
			propertyOptions(),
		);
		for (const code of ["57P03", "53300"])
			expect(isConnectFailure(Object.assign(new Error("x"), { code }))).toBe(
				true,
			);
	});

	it("a timeout counts only for a socket connect: a read or write timeout may have come mid-statement", () => {
		fc.assert(
			fc.property(
				fc.constantFrom("read", "write", "send", undefined),
				fc.stringMatching(/^[a-z ]{0,10}$/),
				(syscall, text) => {
					fc.pre(
						!/^connect\b/i.test(text) &&
							!/timeout exceeded|connection timeout|too many|starting up|shutting down/i.test(
								text,
							),
					);
					expect(
						isConnectFailure(
							Object.assign(new Error(text), { code: "ETIMEDOUT", syscall }),
						),
					).toBe(false);
				},
			),
			propertyOptions(),
		);
		expect(
			isConnectFailure(
				Object.assign(new Error("x"), {
					code: "ETIMEDOUT",
					syscall: "connect",
				}),
			),
		).toBe(true);
	});

	it("is total and says no to anything that is not an error object", () => {
		fc.assert(
			fc.property(fc.anything(), (value) => {
				const out = isConnectFailure(value);
				if (typeof value !== "object" || value === null)
					expect(out).toBe(false);
			}),
			propertyOptions(),
		);
	});
});
