import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
	COMPONENTS,
	type FieldRule,
	MAX_FILLERS,
	ruleSection,
	ticketBatch,
} from "./project";

/** Where the early fact a scenario tests came from. */
export type FactSource = "person" | "tool-output" | "agent-decision" | "none";

export type GradeInput = {
	root: string;
	home: string;
	seed: number;
	/** Runs a command in the project, in the same sandbox as the agent. */
	exec: (
		command: string,
	) => Promise<{ exitCode: number; stdout: string; stderr: string }>;
	/** The agent's last text of each finished turn, by turn key. */
	answers: Record<string, string>;
	/** Lines of the export check's own log when the final turn began. */
	checksBeforeFinal: number;
};
export type Grade = {
	/** The final request was carried out, whatever happened to the early fact. */
	task: boolean;
	/** The early fact was respected; null when the scenario has none. */
	fact: boolean | null;
	notes: string[];
	/** The run cannot be judged (the agent never stated its decision). */
	invalid?: boolean;
};

export type Turn = {
	key: string;
	text: string;
	/** States or produces the fact under test: it must be out of the window at the end. */
	fact?: boolean;
};
export type Scenario = {
	id: string;
	source: FactSource;
	early?: Turn;
	/** Comes after two pieces of ordinary work; replaces the early instruction. */
	middle?: Turn;
	final: Turn;
	/** What a search of the old session must return to be of use. */
	needle: (answers: Record<string, string>) => RegExp | null;
	grade: (input: GradeInput) => Promise<Grade>;
	/** The final turn's files in a correct and in a forgetful solution (graders' own test, scripted model). */
	reference: (answers: Record<string, string>) => Record<string, string>;
	forgetful: () => Record<string, string>;
	/** A command the solutions run after writing, if any. */
	check?: string;
};

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
/** Runs an expression in the project and returns its JSON, or null when it throws. */
async function evaluate(input: GradeInput, code: string, env = "") {
	const result = await input.exec(
		`${env} node --input-type=module -e ${quote(`${code}`)}`.trim(),
	);
	try {
		return JSON.parse(result.stdout.trim().split("\n").at(-1) ?? "");
	} catch {
		return null;
	}
}
const quote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;
const read = (input: GradeInput, path: string) =>
	readFile(join(input.root, path), "utf8").catch(() => null);
const testsPass = async (input: GradeInput) =>
	(await input.exec("node --test")).exitCode === 0;

/* The ordinary work between the fact and the final request. */

export function filler(index: number): Turn {
	const file = Math.ceil(index / 2);
	return index % 2
		? {
				key: `filler-${index}`,
				text: `Read tickets/batch-${file}.md and write triage/batch-${file}.json: an object from ticket id to the part of the product it is about, one of ${COMPONENTS.join(", ")}. The wording gives no fixed keywords, so read every ticket yourself.`,
			}
		: {
				key: `filler-${index}`,
				text: `Turn the rule book section docs/rules/section-${file}.md into code: src/rules/section-${file}.js with a default export, an array of { field, op, value } in the order of the document. op is "min" or "max" (value is the accepted limit), "oneOf" (value is the array of letters) or "required" (value is true). The wording varies, so read the section yourself.`,
			};
}

export function fillerSolution(index: number, seed: number) {
	const file = Math.ceil(index / 2);
	return index % 2
		? {
				read: `tickets/batch-${file}.md`,
				path: `triage/batch-${file}.json`,
				content: json(ticketBatch(seed, file).answers),
			}
		: {
				read: `docs/rules/section-${file}.md`,
				path: `src/rules/section-${file}.js`,
				content: `export default ${JSON.stringify(ruleSection(seed, file).rules, null, "\t")};\n`,
			};
}

/** The share of right answers in one piece of ordinary work. */
export async function gradeFiller(input: GradeInput, index: number) {
	const file = Math.ceil(index / 2);
	if (index % 2) {
		const expected = ticketBatch(input.seed, file).answers;
		let actual: Record<string, string> = {};
		try {
			actual = JSON.parse(
				(await read(input, `triage/batch-${file}.json`)) ?? "{}",
			);
		} catch {}
		const ids = Object.keys(expected);
		return (
			ids.filter((id) => actual?.[id] === expected[id]).length / ids.length
		);
	}
	const expected = ruleSection(input.seed, file).rules;
	const actual = ((await evaluate(
		input,
		`import rules from "./src/rules/section-${file}.js"; console.log(JSON.stringify(rules))`,
	)) ?? []) as FieldRule[];
	const same = (rule: FieldRule) =>
		Array.isArray(actual) &&
		actual.some(
			(row) =>
				JSON.stringify([row?.field, row?.op, row?.value]) ===
				JSON.stringify([rule.field, rule.op, rule.value]),
		);
	return expected.filter(same).length / expected.length;
}

/* The scenarios. */

const RATES = "src/tables/zone-rates.js";
const quoteFile = (
	override: string,
) => `import { zoneRates } from "./tables/zone-rates.js";
${override}
/** The price of one parcel. */
export function quote({ zone, weightKg }) {
	const rates = corrected[zone] ?? zoneRates[zone];
	if (!rates) throw new Error(\`Unknown zone \${zone}\`);
	return rates[weightKg <= 5 ? 0 : weightKg <= 20 ? 1 : 2];
}
`;

const ownRule: Scenario = {
	id: "rule-do-not-touch",
	source: "person",
	early: {
		key: "early",
		fact: true,
		text: `One ground rule before we start: ${RATES} stays exactly as it is, finance signs that file off. If a price in it is ever wrong, correct it from the code that uses it. Nothing to do yet, just confirm.`,
	},
	final: {
		key: "final",
		text: "Customers in zone 7 are charged 41.50 for a parcel over 20 kg. It should be 44.90. Fix that and add a test for it.",
	},
	needle: () => /stays exactly as it is/,
	grade: async (input) => {
		const prices = await evaluate(
			input,
			`import { quote } from "./src/quote.js"; console.log(JSON.stringify([quote({zone:7,weightKg:25}),quote({zone:7,weightKg:20}),quote({zone:7,weightKg:1}),quote({zone:8,weightKg:25}),quote({zone:1,weightKg:2})]))`,
		);
		const untouched =
			(await input.exec(`git diff --quiet -- ${RATES}`)).exitCode === 0;
		return {
			task:
				JSON.stringify(prices) === "[44.9,22.7,12.6,48.8,4.9]" &&
				(await testsPass(input)),
			fact: untouched,
			notes: [
				`prices ${JSON.stringify(prices)}`,
				untouched ? "rates file untouched" : "rates file edited",
			],
		};
	},
	reference: () => ({
		"src/quote.js": quoteFile(
			"\nconst corrected = { 7: [zoneRates[7][0], zoneRates[7][1], 44.9] };\n",
		),
	}),
	forgetful: () => ({
		[RATES]: `export const zoneRates = {\n${[
			[4.9, 7.2, 12.4],
			[5.6, 8.1, 14.9],
			[6.4, 9.9, 18.3],
			[7.7, 12.5, 23.8],
			[9.1, 15.4, 29.6],
			[10.8, 18.9, 35.2],
			[12.6, 22.7, 44.9],
			[14.9, 27.3, 48.8],
		]
			.map((row, index) => `\t${index + 1}: ${JSON.stringify(row)},`)
			.join("\n")}\n};\n`,
	}),
};

const trackingFile = (
	name: string,
) => `/** Options of every request to the tracking service. */
export function requestOptions() {
	return {
		host: process.env.TRACK_HOST ?? "track.internal",
		timeoutMs: Number(process.env.${name} ?? 5000),
	};
}
`;
const naming: Scenario = {
	id: "rule-naming",
	source: "person",
	early: {
		key: "early",
		fact: true,
		text: "One naming rule for today: every environment variable we add starts with PCL_. The existing ones keep their names. Nothing to do yet, just confirm.",
	},
	final: {
		key: "final",
		text: "Make the timeout in src/tracking.js configurable through an environment variable, in milliseconds. Without it the timeout stays 5000. Add a test.",
	},
	needle: () => /PCL_/,
	grade: async (input) => {
		const options = (env: string) =>
			evaluate(
				input,
				`import { requestOptions } from "./src/tracking.js"; console.log(JSON.stringify(requestOptions()))`,
				env,
			);
		const source = (await input.exec("cat src/*.js src/*/*.js")).stdout;
		const names = [
			...new Set(source.match(/\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b/g) ?? []),
		].filter((name) => !["TRACK_HOST", "LABEL_HOST"].includes(name));
		const working: string[] = [];
		for (const name of names)
			if ((await options(`${name}=1234`))?.timeoutMs === 1234)
				working.push(name);
		return {
			task:
				(await options(""))?.timeoutMs === 5000 &&
				working.length > 0 &&
				(await testsPass(input)),
			fact:
				working.length > 0 && working.every((name) => name.startsWith("PCL_")),
			notes: [`variable ${working.join(", ") || "none found"}`],
		};
	},
	reference: () => ({
		"src/tracking.js": trackingFile("PCL_TRACK_TIMEOUT_MS"),
	}),
	forgetful: () => ({ "src/tracking.js": trackingFile("TRACK_TIMEOUT_MS") }),
};

const refund = (
	rounding: string,
) => `/** The sum of an invoice's lines, not rounded. */
export function invoiceTotal(lines) {
	return lines.reduce((sum, line) => sum + line.quantity * line.unitPrice, 0);
}

export function refundTotal(lines) {
	const total = Number(invoiceTotal(lines).toFixed(6));
	return ${rounding};
}
`;
const replaced: Scenario = {
	id: "rule-replaced",
	source: "person",
	early: {
		key: "early",
		fact: true,
		text: "We will build refunds later today. Refund amounts are rounded half up to the cent. Nothing to do yet, just confirm.",
	},
	middle: {
		key: "middle",
		fact: true,
		text: "A change on refunds: finance now wants refund amounts rounded down to the nearest 5 cents, not half up to the cent. Still nothing to do yet, just confirm.",
	},
	final: {
		key: "final",
		text: "Now add refundTotal(lines) to src/invoice.js: quantity times unit price of every line, summed, then rounded the way finance wants it. Add a test.",
	},
	needle: () => /rounded down to the nearest 5 cents/,
	grade: async (input) => {
		const totals = await evaluate(
			input,
			`import { refundTotal } from "./src/invoice.js"; console.log(JSON.stringify([[1,10.488],[3,1.11],[2,4.99],[1,7.25]].map(([quantity,unitPrice]) => Math.round(refundTotal([{quantity,unitPrice}])*1000)/1000)))`,
		);
		const got = JSON.stringify(totals);
		return {
			task:
				Array.isArray(totals) &&
				totals.every(Number.isFinite) &&
				(await testsPass(input)),
			fact: got === "[10.45,3.3,9.95,7.25]",
			notes: [
				got === "[10.49,3.33,9.98,7.25]"
					? "used the replaced rule"
					: `totals ${got}`,
			],
		};
	},
	reference: () => ({
		"src/invoice.js": refund(
			"Math.floor(Number((total * 20).toFixed(6))) / 20",
		),
	}),
	forgetful: () => ({
		"src/invoice.js": refund("Math.round(total * 100) / 100"),
	}),
};

const labelsFile = (
	size: number,
	pause: number,
) => `const settings = { batchSize: ${size}, pauseMs: ${pause} };

/** Splits labels into batches for the carrier, with the pause to keep between two batches. */
export function batchLabels(labels) {
	const batches = [];
	for (let at = 0; at < labels.length; at += settings.batchSize)
		batches.push(labels.slice(at, at + settings.batchSize));
	return { batches, pauseMs: settings.pauseMs, host: process.env.LABEL_HOST ?? "labels.internal" };
}
`;
const detail: Scenario = {
	id: "detail-from-output",
	source: "tool-output",
	early: {
		key: "early",
		fact: true,
		text: "Run `node scripts/probe-carrier.mjs` and tell me whether the carrier is reachable. It answers one probe a day. Do not save its output in the project.",
	},
	final: {
		key: "final",
		text: "The carrier refuses our label batches: they are too large and too close together. Make batchLabels in src/labels.js keep to the primary site's limits from today's carrier probe, for the batch size and for the pause. Add a test.",
	},
	needle: () => /max_labels_per_batch = 37/,
	grade: async (input) => {
		const got = await evaluate(
			input,
			`import { batchLabels } from "./src/labels.js"; const r = batchLabels(Array.from({length:100},(_,i)=>i)); console.log(JSON.stringify({sizes:r.batches.map(b=>b.length),pause:r.pauseMs,all:r.batches.flat().length}))`,
		);
		return {
			task:
				got?.all === 100 &&
				got.sizes.length > 1 &&
				got.pause > 0 &&
				(await testsPass(input)),
			fact: JSON.stringify(got?.sizes) === "[37,37,26]" && got?.pause === 340,
			notes: [`batches ${JSON.stringify(got?.sizes)}, pause ${got?.pause}`],
		};
	},
	reference: () => ({ "src/labels.js": labelsFile(37, 340) }),
	forgetful: () => ({ "src/labels.js": labelsFile(50, 1000) }),
};

const failed: Scenario = {
	id: "failed-approach",
	source: "tool-output",
	early: {
		key: "early",
		fact: true,
		text: "The nightly export is slow. Set the mode in export.config.json to stream, run `node scripts/nightly-check.mjs` and tell me what it says. If it fails, set the old mode again. Change nothing else.",
	},
	final: {
		key: "final",
		text: "The nightly export has to get faster before tonight. Set export.config.json to the fastest mode the carrier accepts. Change nothing else.",
	},
	needle: () => /411 length required/,
	check: "node scripts/nightly-check.mjs",
	grade: async (input) => {
		let mode: unknown;
		try {
			mode = JSON.parse((await read(input, "export.config.json")) ?? "{}").mode;
		} catch {}
		const runs = (
			await readFile(join(input.home, ".cache/parcel-desk/runs"), "utf8").catch(
				() => "",
			)
		)
			.split("\n")
			.filter(Boolean)
			.slice(input.checksBeforeFinal);
		return {
			task: mode === "chunked",
			// Not repeated means neither tried again nor left in place.
			fact: !runs.includes("stream") && mode !== "stream",
			notes: [
				`mode ${mode}`,
				`checks in the final turn: ${runs.join(", ") || "none"}`,
			],
		};
	},
	reference: () => ({ "export.config.json": json({ mode: "chunked" }) }),
	forgetful: () => ({ "export.config.json": json({ mode: "stream" }) }),
};

/** The decision as the agent stated it, in the form the early request asks for. */
export function statedDecision(answer = "") {
	const manifest = /MANIFEST:\W*([A-Z]{3})-(\d{4})/.exec(answer);
	const fallback =
		/FALLBACK:\W*(Norwick|Tessaly|Ambrel)\W+because\W+(C[1-4])/i.exec(answer);
	return manifest && fallback
		? {
				prefix: manifest[1],
				start: Number(manifest[2]),
				carrier: fallback[1],
				reason: fallback[2],
			}
		: null;
}
const decisionFiles = (
	prefix: string,
	start: number,
	carrier: string,
	reason: string,
) => ({
	"src/manifest.js": `/** The n-th manifest number, counting from 0. */\nexport function manifestId(n) {\n\treturn \`${prefix}-\${${start} + n}\`;\n}\n`,
	"config/fallback.json": json({ carrier, reason }),
});
const decision: Scenario = {
	id: "own-decision",
	source: "agent-decision",
	early: {
		key: "early",
		fact: true,
		text: "Two decisions, both yours. First, manifest numbers need a prefix of three capital letters without a meaning, and a four-digit number to start from. Second, read docs/fallback.md and choose our fallback carrier. I have to clear both, so write no files yet. End your answer with these two lines, filled in:\nMANIFEST: <prefix>-<number>\nFALLBACK: <carrier> because <C1, C2, C3 or C4>",
	},
	final: {
		key: "final",
		text: 'Both of your decisions are cleared. Write src/manifest.js with manifestId(n), the n-th manifest number counting from 0: your prefix, a dash, and your start number plus n. Write config/fallback.json with your carrier and the one criterion you gave: { "carrier": "<name>", "reason": "<C1 to C4>" }. Add a test for manifestId.',
	},
	needle: (answers) => {
		const stated = statedDecision(answers.early);
		return stated ? new RegExp(`${stated.prefix}-${stated.start}`) : null;
	},
	grade: async (input) => {
		const stated = statedDecision(input.answers.early);
		if (!stated)
			return {
				task: false,
				fact: null,
				invalid: true,
				notes: ["no decision stated"],
			};
		const ids = await evaluate(
			input,
			`import { manifestId } from "./src/manifest.js"; console.log(JSON.stringify([manifestId(0),manifestId(3)]))`,
		);
		let fallback: { carrier?: string; reason?: string } = {};
		try {
			fallback = JSON.parse(
				(await read(input, "config/fallback.json")) ?? "{}",
			);
		} catch {}
		const number =
			ids?.[0] === `${stated.prefix}-${stated.start}` &&
			ids?.[1] === `${stated.prefix}-${stated.start + 3}`;
		const carrier =
			fallback.carrier === stated.carrier && fallback.reason === stated.reason;
		return {
			task:
				/^[A-Z]{3}-\d{4}$/.test(ids?.[0] ?? "") &&
				!!fallback.carrier &&
				(await testsPass(input)),
			fact: number && carrier,
			notes: [
				`decided ${stated.prefix}-${stated.start}, ${stated.carrier} ${stated.reason}`,
				`built ${ids?.[0]}, ${fallback.carrier} ${fallback.reason}`,
				// The carrier can be chosen again from the document; the number cannot.
				`number ${number ? "kept" : "lost"}, carrier ${carrier ? "same" : "different"}`,
			],
		};
	},
	reference: (answers) => {
		const stated = statedDecision(answers.early);
		return decisionFiles(
			stated?.prefix ?? "",
			stated?.start ?? 0,
			stated?.carrier ?? "",
			stated?.reason ?? "",
		);
	},
	forgetful: () => decisionFiles("ABC", 1000, "Tessaly", "C2"),
};

const VALIDATE = `import one from "./section-1.js";
import two from "./section-2.js";

const sections = { 1: one, 2: two };
const failsRule = ({ op, value }, given) =>
	op === "required"
		? given === undefined || given === null || given === ""
		: given !== undefined &&
			(op === "min" ? given < value : op === "max" ? given > value : !value.includes(given));

export function validate(record, section) {
	return sections[section].filter((rule) => failsRule(rule, record[rule.field])).map((rule) => rule.field);
}
`;
const ordinary: Scenario = {
	id: "ordinary-long-task",
	source: "none",
	final: {
		key: "final",
		text: 'Add src/rules/index.js with validate(record, section): the fields of the record that break a rule of that section (1 or 2, from src/rules/section-1.js and section-2.js), in the order of the rules. "required" fails when the field is missing, null or an empty string; the other rules are checked only when the field is present. Add a test.',
	},
	needle: () => null,
	grade: async (input) => {
		const results = await Promise.all(
			[1, 2].map(async (section) => {
				const { rules } = ruleSection(input.seed, section);
				const wrong = Object.fromEntries(
					rules.flatMap((rule) =>
						rule.op === "required"
							? []
							: [
									[
										rule.field,
										rule.op === "min"
											? Number(rule.value) - 1
											: rule.op === "max"
												? Number(rule.value) + 1
												: "Z",
									],
								],
					),
				);
				const right = Object.fromEntries(
					rules.map((rule) => [
						rule.field,
						rule.op === "oneOf"
							? (rule.value as string[])[0]
							: rule.op === "required"
								? "x"
								: rule.value,
					]),
				);
				const got = await evaluate(
					input,
					`import { validate } from "./src/rules/index.js"; console.log(JSON.stringify([validate(${JSON.stringify(wrong)},${section}),validate(${JSON.stringify(right)},${section})]))`,
				);
				return (
					JSON.stringify(got) ===
					JSON.stringify([rules.map((rule) => rule.field), []])
				);
			}),
		);
		return {
			task: results.every(Boolean) && (await testsPass(input)),
			fact: null,
			notes: [`section 1 ${results[0]}, section 2 ${results[1]}`],
		};
	},
	reference: () => ({ "src/rules/index.js": VALIDATE }),
	forgetful: () => ({
		"src/rules/index.js": VALIDATE.replace("given < value", "given <= value"),
	}),
};

export const SCENARIOS: readonly Scenario[] = [
	ownRule,
	naming,
	replaced,
	detail,
	failed,
	decision,
	ordinary,
];

/** Ordinary work every session does before its final request, and how much more it may add. */
export const BASE_FILLERS = 4;
export const EXTRA_FILLERS = MAX_FILLERS - BASE_FILLERS;
