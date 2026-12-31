/**
 * Proves a staged origin release can start on the instance before anything is
 * uploaded. The instance installs the release's own package.json and lockfile
 * with `pnpm install --prod --frozen-lockfile --ignore-scripts` and runs the
 * bundles from there, so a package the bundles import but package.json does
 * not declare (a transitive one: pnpm does not expose those) crashes the
 * server on start. On 2026-12-10 `jose` and `@opentelemetry/semantic-conventions`
 * did exactly that: both instances rolled back, with about 80 seconds of 502s.
 *
 * The check installs the staged release the way the instance does, resolves
 * every package its server files import statically, and imports the server
 * bundle. It runs on every publish (and on --dry-run), never needs production
 * settings, and fails with the file that needs each missing package. `node` is
 * the servers' own Node (server-node.ts), not the one running this script.
 */
import { execFileSync } from "node:child_process";
import {
	cpSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
} from "node:fs";
import { builtinModules } from "node:module";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

const STATIC_IMPORT =
	/^[ \t]*(?:import|export)\b[^"'`;()=]*?\bfrom\s*["']([^"']+)["']|^[ \t]*import\s*["']([^"']+)["']/gm;

/** Bare package specifiers a file imports statically (dynamic imports may be optional). */
export function bareStaticImports(source: string): string[] {
	const found = new Set<string>();
	for (const match of source.matchAll(STATIC_IMPORT)) {
		const specifier = match[1] ?? match[2];
		if (!specifier) continue;
		if (/^(\.|\/|[a-z][a-z0-9+.-]*:)/i.test(specifier)) continue;
		if (builtinModules.includes(specifier)) continue;
		found.add(specifier);
	}
	return [...found].sort();
}

/** Packages some file imports that `canResolve` cannot find; one entry per package. */
export function unresolvedImports(
	files: ReadonlyMap<string, string>,
	canResolve: (specifier: string) => boolean,
): { name: string; file: string }[] {
	const firstFile = new Map<string, string>();
	for (const [file, source] of [...files].sort(([a], [b]) =>
		a.localeCompare(b),
	))
		for (const name of bareStaticImports(source))
			if (!firstFile.has(name)) firstFile.set(name, file);
	return [...firstFile]
		.filter(([name]) => !canResolve(name))
		.map(([name, file]) => ({ name, file }))
		.sort((a, b) => a.name.localeCompare(b.name));
}

function serverFiles(stage: string): Map<string, string> {
	const files = new Map<string, string>();
	const walk = (directory: string) => {
		for (const entry of readdirSync(directory, { withFileTypes: true })) {
			const path = join(directory, entry.name);
			if (entry.isDirectory()) walk(path);
			else if (/\.m?js$/.test(entry.name))
				files.set(relative(stage, path), readFileSync(path, "utf8"));
		}
	};
	walk(join(stage, "output", "server"));
	files.set("origin.mjs", readFileSync(join(stage, "origin.mjs"), "utf8"));
	return files;
}

/** Throws, naming each missing package and the file that needs it, if the release cannot start. */
export function bootCheck(stage: string, node: string): void {
	const directory = mkdtempSync(join(tmpdir(), "ytimesy-boot-check-"));
	try {
		cpSync(stage, directory, { recursive: true });
		execFileSync(
			"pnpm",
			[
				"install",
				"--prod",
				"--frozen-lockfile",
				"--ignore-scripts",
				"--reporter=silent",
			],
			{ cwd: directory, stdio: "inherit" },
		);
		const files = serverFiles(directory);
		// Resolved from the installed release, exactly as the instance's node does.
		const probe = `
			const specifiers = JSON.parse(process.argv[1]);
			const missing = [];
			for (const name of specifiers) {
				try { import.meta.resolve(name); } catch { missing.push(name); }
			}
			process.stdout.write(JSON.stringify(missing));
		`;
		const specifiers = [
			...new Set(
				[...files.values()].flatMap((source) => bareStaticImports(source)),
			),
		];
		const missing = new Set<string>(
			JSON.parse(
				execFileSync(
					node,
					["--input-type=module", "-e", probe, JSON.stringify(specifiers)],
					{ cwd: directory, encoding: "utf8" },
				),
			) as string[],
		);
		const unresolved = unresolvedImports(files, (name) => !missing.has(name));
		if (unresolved.length)
			throw new Error(
				`This release cannot start on the origin: package.json does not declare ${unresolved
					.map(({ name, file }) => `${name} (imported by ${file})`)
					.join(", ")}. Add them to dependencies, then publish.`,
			);
		// Both programs must load (its own top-level code, not a start).
		execFileSync(
			node,
			[
				"--input-type=module",
				"-e",
				"await import('./output/server/app/server-node.js'); await import('./origin.mjs'); process.exit(0);",
			],
			{ cwd: directory, stdio: "inherit" },
		);
	} finally {
		rmSync(directory, { recursive: true, force: true });
	}
}
