/**
 * Looks a generated position up in a source map (version 3), enough for the
 * issue page: no names table, no sources content. Source maps live in R2 at
 * `sourcemaps/<build-id>/<bundle file>.map` (see sourceMapKey).
 */

/** R2 key of a bundle file's source map: sourcemaps/<app version or build id>/<file>.map */
export function sourceMapKey(appVersion: string, file: string) {
	return `sourcemaps/${appVersion}/${file}.map`;
}

const BASE64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

function decodeVlq(segment: string): number[] {
	const values: number[] = [];
	let shift = 0;
	let value = 0;
	for (const char of segment) {
		const digit = BASE64.indexOf(char);
		if (digit < 0) return [];
		value += (digit & 31) << shift;
		if (digit & 32) shift += 5;
		else {
			values.push(value & 1 ? -(value >> 1) : value >> 1);
			value = 0;
			shift = 0;
		}
	}
	return values;
}

export type SourceMap = {
	version?: number;
	sources?: string[];
	mappings?: string;
};

export type OriginalPosition = { source: string; line: number; column: number };

/** The original position of a 1-based generated line and column, or null. */
export function originalPosition(
	map: SourceMap,
	line: number,
	column: number,
): OriginalPosition | null {
	if (typeof map.mappings !== "string" || !Array.isArray(map.sources))
		return null;
	const lines = map.mappings.split(";");
	let source = 0;
	let originalLine = 0;
	let originalColumn = 0;
	for (let index = 0; index < lines.length && index < line; index++) {
		let generatedColumn = 0;
		let best: OriginalPosition | null = null;
		for (const segment of (lines[index] ?? "").split(",")) {
			if (!segment) continue;
			const fields = decodeVlq(segment);
			generatedColumn += fields[0] ?? 0;
			if (fields.length >= 4) {
				source += fields[1] ?? 0;
				originalLine += fields[2] ?? 0;
				originalColumn += fields[3] ?? 0;
				if (index === line - 1 && generatedColumn <= column - 1) {
					const name = map.sources[source];
					if (name !== undefined)
						best = {
							source: name,
							line: originalLine + 1,
							column: originalColumn + 1,
						};
				}
			}
		}
		if (index === line - 1) return best;
	}
	return null;
}
