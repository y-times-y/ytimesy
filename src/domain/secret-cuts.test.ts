import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import {
	maskSecretWindow,
	REDACTED,
	redactSecretValues,
	secretTextForms,
	withoutCutSecrets,
} from "./project-secret";
import { VM_SECRETS_PYTHON } from "./vm-secret-redaction";

// Made-up values. LONGER starts with KEY; EDGE starts with the end of KEY.
const KEY = "QZWXJKVB-7319";
const LONGER = `${KEY}-UYPD`;
const EDGE = "B-7319MHGF";
const LINES = "XKCD-1st\nXKCD-2nd\nXKCD-3rd";
const VALUES = [KEY, LONGER, EDGE, LINES];
const FORMS = secretTextForms(VALUES);

/** Whether `shown` has four characters in a row of any form (fewer say nothing here). */
function partShown(shown: string, forms = FORMS) {
	const clean = shown.replaceAll(REDACTED, "\u0000");
	for (const form of forms)
		for (let at = 0; at + 4 <= form.length; at++)
			if (clean.includes(form.slice(at, at + 4))) return form.slice(at, at + 4);
	return null;
}

const TEXTS = [
	`lead . ${KEY} . trail`,
	`lead . ${LONGER} . trail`,
	`back to back ${KEY}${KEY}${LONGER} . trail`,
	`overlapping ${KEY}MHGF . trail`,
	`lines ${LINES} . trail`,
	`hex ${Buffer.from(KEY).toString("hex")} . trail`,
	`url ${encodeURIComponent(`${LINES}`)} . trail`,
	`plain text without any`,
];

function python(program: string, input: unknown) {
	const ran = spawnSync("python3", ["-c", `${VM_SECRETS_PYTHON}\n${program}`], {
		input: JSON.stringify(input),
		encoding: "utf8",
	});
	if (ran.status !== 0) throw new Error(ran.stderr);
	return JSON.parse(ran.stdout);
}

describe("a cut through a secret", () => {
	it("shows no part of it, whatever the offset of either cut", () => {
		for (const text of TEXTS)
			for (let start = 0; start <= text.length; start++)
				for (let end = start; end <= text.length; end++) {
					const { text: shown } = maskSecretWindow(
						{
							before: text.slice(0, start),
							text: text.slice(start, end),
							after: text.slice(end),
						},
						FORMS,
					);
					expect({ text, start, end, part: partShown(shown) }).toEqual({
						text,
						start,
						end,
						part: null,
					});
				}
	});

	it("leaves everything else as it was", () => {
		expect(
			maskSecretWindow(
				{ before: "ab", text: `cd ${KEY} ef`, after: "gh" },
				FORMS,
			).text,
		).toBe(`cd ${REDACTED} ef`);
		expect(
			maskSecretWindow({ before: KEY.slice(0, 5), text: KEY.slice(5) }, FORMS)
				.text,
		).toBe(REDACTED);
		expect(maskSecretWindow({ text: "plain" }, FORMS).text).toBe("plain");
		expect(maskSecretWindow({ text: "plain" }, []).text).toBe("plain");
	});

	it("replaces two values that overlap as one", () => {
		expect(redactSecretValues(`a ${KEY}MHGF b`, VALUES)).toBe(
			`a ${REDACTED} b`,
		);
		expect(redactSecretValues(`${KEY}${KEY}`, VALUES)).toBe(
			REDACTED + REDACTED,
		);
	});

	it("holds back a tail that may become a secret, and shows it once it did not", () => {
		for (let size = 1; size < KEY.length; size++) {
			const { text, held } = maskSecretWindow(
				{ text: `now ${KEY.slice(0, size)}` },
				FORMS,
				{ goesOn: true },
			);
			expect(text).toBe("now ");
			expect(held).toBe(KEY.slice(0, size));
		}
		expect(maskSecretWindow({ text: "now Q" }, FORMS)).toEqual({
			text: "now Q",
			held: "",
		});
	});

	it("leaves nothing of a value at the ends of a text whose start is gone", () => {
		for (const text of TEXTS)
			for (let start = 0; start <= text.length; start++)
				for (const end of [start + 3, start + 11, start + 20, text.length]) {
					const shown = withoutCutSecrets(text.slice(start, end), VALUES, {
						goesOn: true,
					});
					expect({ text, start, end, part: partShown(shown) }).toEqual({
						text,
						start,
						end,
						part: null,
					});
				}
	});

	it("keeps the lines of a value that has several", () => {
		expect(
			maskSecretWindow({ text: `a\n${LINES}\nb` }, FORMS, {
				keepNewlines: true,
			}).text.split("\n"),
		).toHaveLength(5);
	});
});

describe("the same on the VM", () => {
	it("masks a window of a file at every offset, and holds back a live tail", () => {
		const shown = python(
			`import io, sys
spec = json.load(sys.stdin); forms = secret_forms(spec['values']); out = []
for text in spec['texts']:
    for start in range(len(text) + 1):
        for size in (1, 2, 5, 9, 14, 30, 80):
            for goes_on in (False, True):
                got = window(io.StringIO(text, newline=''), start, size, forms, 7, goes_on)
                out.append([text, start, size, goes_on, got])
print(json.dumps(out))`,
			{ values: VALUES, texts: TEXTS },
		) as [
			string,
			number,
			number,
			boolean,
			{ text: string; end: number; more: boolean; around: [string, string] },
		][];
		for (const [text, start, size, goesOn, got] of shown) {
			const at = { text, start, size, goesOn };
			expect({ ...at, part: partShown(got.text) }).toEqual({
				...at,
				part: null,
			});
			expect({ ...at, part: partShown(got.around.join("|")) }).toEqual({
				...at,
				part: null,
			});
			const end = Math.min(text.length, start + size);
			expect(got.more).toBe(text.length > start + size);
			if (!goesOn) {
				expect(got.end).toBe(Math.max(start, end));
				expect(got.text).toBe(
					maskSecretWindow(
						{
							before: text.slice(0, start),
							text: text.slice(start, end),
							after: text.slice(end),
						},
						FORMS,
					).text,
				);
			}
		}
	});

	it("reads a file in pages that follow each other without a gap or a part", () => {
		const pages = python(
			`import io, sys
spec = json.load(sys.stdin); forms = secret_forms(spec['values']); out = []
for text in spec['texts']:
    for size in range(1, 24):
        at, shown = 0, []
        while True:
            page = window(io.StringIO(text, newline=''), at, size, forms)
            shown.append(page['text']); at = page['end']
            if not page['more']: break
        out.append([at == len(text), shown])
print(json.dumps(out))`,
			{ values: VALUES, texts: TEXTS },
		) as [boolean, string[]][];
		for (const [whole, shown] of pages) {
			expect(whole).toBe(true);
			for (const page of shown) expect(partShown(page)).toBeNull();
			expect(partShown(shown.join(""))).toBeNull();
		}
	});

	it("streams a text in pieces of any size to the same result as in one", () => {
		const streamed = python(
			`import sys
spec = json.load(sys.stdin); forms = secret_forms(spec['values']); out = []
text = ' '.join(spec['texts']) * 2
for size in list(range(1, 70)) + [len(text)]:
    count = [0]
    pieces = list(masked((text[at:at + size] for at in range(0, len(text), size)), forms, count=count))
    out.append([''.join(pieces), count[0], max(map(len, pieces))])
lines = ''.join(masked((text[at:at + 3] for at in range(0, len(text), 3)), forms, lines=True))
print(json.dumps([out, lines]))`,
			{ values: VALUES, texts: TEXTS },
		) as [[string, number, number][], string];
		const text = TEXTS.join(" ").repeat(2);
		const whole = redactSecretValues(text, VALUES);
		for (const [shown, count] of streamed[0]) {
			expect(shown).toBe(whole);
			expect(count).toBe(whole.split(REDACTED).length - 1);
		}
		expect(streamed[1].split("\n")).toHaveLength(text.split("\n").length);
		expect(partShown(streamed[1])).toBeNull();
	});

	it("keeps no more than a piece of a long output, even one that is all secret", () => {
		const [most, end] = python(
			`import sys, tracemalloc
spec = json.load(sys.stdin); forms = secret_forms(spec['values'])
tracemalloc.start()
shown = 0
for piece in masked(('A' * 65536 for _ in range(400)), forms): shown += len(piece)
print(json.dumps([tracemalloc.get_traced_memory()[1], shown]))`,
			{ values: ["ZZZZZZZZZ"] },
		) as [number, number];
		expect(end).toBe(400 * 65_536);
		expect(most).toBeLessThan(4_000_000);
		const [covered] = python(
			`import sys
forms = secret_forms(json.load(sys.stdin)['values'])
print(json.dumps([''.join(masked(('AAAAAAA' for _ in range(3000)), forms))]))`,
			{ values: ["AAAAAAAA"] },
		) as [string];
		expect(covered).toBe(REDACTED);
	});
});
