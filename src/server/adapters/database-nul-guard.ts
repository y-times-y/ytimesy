import { jsonbText, withoutNul } from "../../domain/jsonb";

/**
 * Every statement sent through database() passes its parameters through here
 * first. Postgres rejects the NUL character in jsonb (22P05) and in text
 * (22021), and it reaches a parameter as a raw NUL or as the JSON escape
 * `\u0000` inside JSON text. A parameter that carries one is rewritten with
 * U+FFFD; everything else is passed on as is. A changed statement is logged
 * once a minute per label, counts only, so the writers that carry NULs can be
 * found (`{"event":"db.nul_sanitized"}`).
 */
const NUL = String.fromCharCode(0);
const ESCAPE = "\\u0000";
const LOG_EVERY_MS = 60_000;
const lastLogged = new Map<string, number>();

export function resetNulSanitizedLog() {
	lastLogged.clear();
}

type Call = (...args: unknown[]) => unknown;
const guarded = Symbol.for("ytimesy.nulSafe");

/**
 * Guards `query` on the pool, and on each client `connect()` hands out (a
 * transaction), in place and once, so the pool keeps its identity (database()
 * returns the same object each call). Callback-form connect() is left alone.
 */
export function nulSafeDatabase<T extends object>(pool: T): T {
	guardQuery(pool);
	const target = pool as { connect?: Call; [guarded]?: true };
	const connect = target.connect;
	if (
		typeof connect === "function" &&
		!(connect as Call & { [guarded]?: true })[guarded]
	) {
		const patched: Call & { [guarded]?: true } = (...args) => {
			const taken = connect.apply(pool, args);
			if (args.length) return taken;
			return taken instanceof Promise
				? taken.then((client) => guardQuery(client as object))
				: taken;
		};
		patched[guarded] = true;
		target.connect = patched;
	}
	return pool;
}

function guardQuery<T extends object>(target: T): T {
	const holder = target as { query?: Call & { [guarded]?: true } };
	const query = holder.query;
	if (typeof query !== "function" || query[guarded]) return target;
	const patched: Call & { [guarded]?: true } = (...args) =>
		query.apply(target, sanitizedArguments(args));
	patched[guarded] = true;
	holder.query = patched;
	return target;
}

/** The (text, values, callback) and ({ text, values }, callback) forms of pg's query(). */
function sanitizedArguments(args: unknown[]): unknown[] {
	const first = args[0];
	if (typeof first === "string") {
		const values = args[1];
		if (!Array.isArray(values)) return args;
		const clean = sanitizedValues(values, first);
		return clean ? [first, clean, ...args.slice(2)] : args;
	}
	if (first && typeof first === "object") {
		const config = first as { text?: unknown; values?: unknown };
		if (!Array.isArray(config.values)) return args;
		const clean = sanitizedValues(config.values, String(config.text ?? ""));
		return clean ? [{ ...config, values: clean }, ...args.slice(1)] : args;
	}
	return args;
}

/** A new values array when a parameter changed, otherwise undefined. */
function sanitizedValues(values: unknown[], sql: string) {
	let copy: unknown[] | undefined;
	let changed = 0;
	for (let index = 0; index < values.length; index += 1) {
		const next = sanitizedValue(values[index]);
		if (next === values[index]) continue;
		copy ??= [...values];
		copy[index] = next;
		changed += 1;
	}
	if (changed) logSanitized(sql, changed);
	return copy;
}

function sanitizedValue(value: unknown): unknown {
	if (typeof value === "string") return sanitizedString(value);
	if (
		value === null ||
		typeof value !== "object" ||
		value instanceof Date ||
		ArrayBuffer.isView(value) ||
		value instanceof ArrayBuffer
	)
		return value;
	let text: string | undefined;
	try {
		text = JSON.stringify(value);
	} catch {
		return value;
	}
	if (typeof text !== "string" || !text.includes(ESCAPE)) return value;
	// Escaped keys and strings both show as the six characters; only a real NUL
	// makes the two serializations differ.
	let clean: string;
	try {
		clean = jsonbText(value);
	} catch {
		return value;
	}
	if (clean === text) return value;
	// pg sends an object as its JSON text; an array keeps its array form.
	return Array.isArray(value) ? (JSON.parse(clean) as unknown) : clean;
}

function sanitizedString(text: string): string {
	if (text.includes(NUL)) text = withoutNul(text);
	if (!text.includes(ESCAPE)) return text;
	const start = text.trimStart()[0];
	if (start !== "{" && start !== "[") return text;
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		return text; // not JSON: the text only mentions the characters
	}
	const clean = jsonbText(parsed);
	// Same as a plain re-serialization: no string held a NUL, leave the text alone.
	return clean === JSON.stringify(parsed) ? text : clean;
}

/** The leading comment of the statement, else its first 40 characters without digits and quoted text. */
function statementLabel(sql: string) {
	const comment = /^\s*\/\*\s*([^*]*?)\s*\*\//.exec(sql);
	if (comment?.[1]) return comment[1].slice(0, 80);
	return sql
		.trimStart()
		.replace(/'(?:[^']|'')*'|"[^"]*"/g, "")
		.replace(/\d+/g, "")
		.replace(/\s+/g, " ")
		.slice(0, 40);
}

function logSanitized(sql: string, params: number) {
	const statement = statementLabel(sql);
	const now = Date.now();
	const last = lastLogged.get(statement);
	if (last !== undefined && now - last < LOG_EVERY_MS) return;
	lastLogged.set(statement, now);
	console.info(
		JSON.stringify({ event: "db.nul_sanitized", statement, params }),
	);
}
