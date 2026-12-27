/**
 * Which journeys a change to the shared journey code (packages/desktop/e2e/*.ts:
 * harness.ts, mods.ts, web.ts, ...) can reach. plan-journeys.sh runs those on a
 * pull request instead of every journey; main always runs them all.
 *
 *   node packages/desktop/e2e/journeys-reached.mjs <base ref>
 *
 * Prints the journey files, one per line, or `all`. A change is followed by
 * name, from each changed function, method or constant to whatever mentions it,
 * so two things with one name count as one: it can name a journey too many,
 * not one too few. What it cannot follow (code outside any declaration) is
 * `all`. Comments and types run nothing and count as no change.
 */
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { basename } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";

const DIR = "packages/desktop/e2e";

const parse = (source) =>
	ts.createSourceFile("shared.ts", source, ts.ScriptTarget.Latest, true);

/** The names a piece of code mentions, types left out. */
function names(node, found = new Set()) {
	if (ts.isTypeNode(node)) return found;
	if (ts.isIdentifier(node) || ts.isPrivateIdentifier(node))
		found.add(node.text);
	else if (ts.isStringLiteralLike(node)) found.add(node.text); // app["send"]
	ts.forEachChild(node, (child) => {
		names(child, found);
	});
	return found;
}

const printer = ts.createPrinter({ removeComments: true });

/**
 * A file's parts: each top-level declaration and each class member, with its
 * code (comments out) and the names it mentions. `owner` is the class of a part
 * that runs whenever one is made (its constructor and field values).
 */
export function partsOf(source) {
	const file = parse(source);
	const parts = [];
	const add = (name, node, owner) =>
		parts.push({
			name,
			owner,
			code: printer.printNode(ts.EmitHint.Unspecified, node, file),
			mentions: names(node),
		});
	for (const statement of file.statements) {
		if (
			ts.isTypeAliasDeclaration(statement) ||
			ts.isInterfaceDeclaration(statement) ||
			(ts.isImportDeclaration(statement) &&
				statement.importClause?.phaseModifier === ts.SyntaxKind.TypeKeyword)
		)
			continue;
		if (ts.isImportDeclaration(statement) && statement.importClause) {
			const from = statement.moduleSpecifier.getText(file);
			const { name, namedBindings: named } = statement.importClause;
			const bound = [
				...(name ? [name] : []),
				...(named && ts.isNamespaceImport(named) ? [named.name] : []),
				...(named && ts.isNamedImports(named) ? named.elements : []),
			];
			for (const one of bound)
				if (!one.isTypeOnly)
					parts.push({
						name: (one.name ?? one).text,
						code: `${one.getText(file)} from ${from}`,
						mentions: new Set(),
					});
		} else if (ts.isClassDeclaration(statement) && statement.name) {
			const owner = statement.name.text;
			for (const clause of statement.heritageClauses ?? [])
				add(owner, clause, owner);
			for (const member of statement.members) {
				const field = !ts.isMethodDeclaration(member) && !ts.isAccessor(member);
				add(
					member.name?.getText(file) ?? "constructor",
					member,
					field ? owner : undefined,
				);
			}
		} else if (ts.isFunctionDeclaration(statement) && statement.name)
			add(statement.name.text, statement);
		else if (ts.isVariableStatement(statement))
			for (const declaration of statement.declarationList.declarations)
				add(declaration.name.getText(file), declaration);
		else add(undefined, statement);
	}
	return parts;
}

const codeByName = (parts) => {
	const code = new Map();
	for (const { name, owner, code: text } of parts) {
		const key = `${owner ?? ""}:${name}`;
		code.set(key, `${code.get(key) ?? ""}${text}\n`);
	}
	return code;
};

/**
 * `files`: each shared file's code before and after (undefined: not there);
 * `journeys`: each journey file's code. Returns the reached journeys or "all".
 */
export function reachedJourneys(files, journeys) {
	const reached = new Set();
	const parts = [];
	for (const { before, after } of files) {
		const old = partsOf(before ?? "");
		const now = partsOf(after ?? "");
		parts.push(...now);
		if (before === after) continue;
		const was = codeByName(old);
		const is = codeByName(now);
		for (const { name, owner } of [...old, ...now]) {
			const key = `${owner ?? ""}:${name}`;
			if (was.get(key) === is.get(key)) continue;
			if (name === undefined) return "all";
			reached.add(name);
			if (owner) reached.add(owner);
		}
	}
	for (let grew = true; grew; ) {
		grew = false;
		for (const { name, owner, mentions } of parts) {
			if (name === undefined) continue;
			if (reached.has(name) && (!owner || reached.has(owner))) continue;
			if (reached.has(name) || [...mentions].some((one) => reached.has(one))) {
				reached.add(name);
				if (owner) reached.add(owner);
				grew = true;
			}
		}
	}
	if (reached.size === 0) return [];
	const hit = Object.entries(journeys)
		.filter(([, source]) =>
			[...names(parse(source))].some((one) => reached.has(one)),
		)
		.map(([file]) => file);
	// Nearly every journey: the few left are worth more than the minutes they cost.
	return hit.length > Object.keys(journeys).length * 0.8 ? "all" : hit;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
	const base = process.argv[2];
	if (!base) {
		console.error("usage: journeys-reached.mjs <base ref>");
		process.exit(2);
	}
	const git = (...args) =>
		execFileSync("git", args, { encoding: "utf8", maxBuffer: 64 << 20 });
	const from = git("merge-base", base, "HEAD").trim();
	const shared = (files) =>
		files.filter((file) => file.endsWith(".ts")).map((file) => basename(file));
	const before = shared(
		git("ls-tree", "--name-only", from, `${DIR}/`).split("\n"),
	);
	const after = shared(readdirSync(DIR));
	const result = reachedJourneys(
		[...new Set([...before, ...after])].map((file) => ({
			before: before.includes(file)
				? git("show", `${from}:${DIR}/${file}`)
				: undefined,
			after: after.includes(file)
				? readFileSync(`${DIR}/${file}`, "utf8")
				: undefined,
		})),
		Object.fromEntries(
			readdirSync(`${DIR}/journeys`)
				.filter((file) => file.endsWith(".e2e.ts"))
				.map((file) => {
					const path = `${DIR}/journeys/${file}`;
					return [path, readFileSync(path, "utf8")];
				}),
		),
	);
	console.log(result === "all" ? "all" : result.join("\n"));
}
