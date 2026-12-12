/**
 * The daily check that the client versions ytimesy identifies as still see
 * every model (.github/workflows/client-versions.yml):
 *
 *   node --import tsx scripts/client-version-watch.ts [--write]
 *
 * Codex: reads the latest stable Codex release and the model list it ships
 * (codex-rs/models-manager/models.json, public: the same `minimal_client_version`
 * the ChatGPT plan catalog answers with). When a listed model needs a newer
 * client than PINNED_CODEX_CLI_VERSION, the plan hides it from ytimesy (GPT-6.3
 * Astra, 2026-12-11); with --write the pin is moved to the latest stable
 * release, for a pull request a person merges. Listed models the registry does
 * not name are reported, never added (a model entry needs its prices and tier).
 *
 * Claude: the latest Agent SDK on npm against PINNED_CLAUDE_AGENT_SDK_VERSION,
 * reported only. Moving it changes how every cloud Claude chat runs, so it is
 * a person's change, made with its own verification.
 *
 * Writes `client-version-watch.json` (what was found) for the workflow.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { compareVersions } from "../src/domain/cli-tools";
import {
	PINNED_CLAUDE_AGENT_SDK_VERSION,
	PINNED_CODEX_CLI_VERSION,
} from "../src/domain/guest-cli-pin";
import { MODEL_REGISTRY } from "../src/domain/model-registry";
import { isRetiredModel } from "../src/domain/retired-model";

type CatalogModel = {
	readonly slug: string;
	readonly visibility?: string;
	readonly minimal_client_version?: string;
};
type Need = { readonly slug: string; readonly needs: string };

const older = (a: string, b: string) => (compareVersions(a, b) ?? 0) < 0;

/** What the Codex pin should do, from the latest release's model list. */
export function codexPinVerdict(input: {
	readonly pin: string;
	readonly latestStable: string;
	readonly catalog: { readonly models: readonly CatalogModel[] };
	readonly knownSlugs: readonly string[];
}) {
	const listed = input.catalog.models.filter(
		(model) => model.visibility === "list" && !isRetiredModel(model.slug),
	);
	const needs = (version: string): Need[] =>
		listed.flatMap((model) =>
			model.minimal_client_version &&
			older(version, model.minimal_client_version)
				? [{ slug: model.slug, needs: model.minimal_client_version }]
				: [],
		);
	const hiddenByPin = needs(input.pin);
	const bumpTo =
		hiddenByPin.length && older(input.pin, input.latestStable)
			? input.latestStable
			: null;
	return {
		bumpTo,
		hiddenByPin,
		stillHiddenAfterBump: bumpTo ? needs(bumpTo) : hiddenByPin,
		notInRegistry: listed
			.map((model) => model.slug)
			.filter((slug) => !input.knownSlugs.includes(slug)),
	};
}

async function json<T>(url: string): Promise<T> {
	const response = await fetch(url, {
		headers: {
			Accept: "application/json",
			"User-Agent": "ytimesy-client-version-watch",
			...(process.env.GITHUB_TOKEN && url.startsWith("https://api.github.com")
				? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` }
				: {}),
		},
		signal: AbortSignal.timeout(20_000),
	});
	if (!response.ok) throw new Error(`${url} answered ${response.status}.`);
	return (await response.json()) as T;
}

async function main() {
	const releases = await json<
		{ tag_name: string; prerelease: boolean; draft: boolean }[]
	>("https://api.github.com/repos/openai/codex/releases?per_page=30");
	const latest = releases
		.filter((release) => !release.prerelease && !release.draft)
		.map((release) => release.tag_name)
		.find((tag) => /^rust-v\d+\.\d+\.\d+$/.test(tag));
	if (!latest) throw new Error("No stable Codex release found.");
	const latestStable = latest.slice("rust-v".length);
	const catalog = await json<{ models: CatalogModel[] }>(
		`https://raw.githubusercontent.com/openai/codex/${latest}/codex-rs/models-manager/models.json`,
	);
	const codex = codexPinVerdict({
		pin: PINNED_CODEX_CLI_VERSION,
		latestStable,
		catalog,
		knownSlugs: MODEL_REGISTRY.flatMap((model) =>
			model.planSlug ? [model.planSlug] : [],
		),
	});
	const sdk = await json<{ version: string }>(
		"https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk/latest",
	);
	const report = {
		codex: { pin: PINNED_CODEX_CLI_VERSION, latestStable, ...codex },
		claudeAgentSdk: {
			pin: PINNED_CLAUDE_AGENT_SDK_VERSION,
			latest: sdk.version,
			behind: older(PINNED_CLAUDE_AGENT_SDK_VERSION, sdk.version),
		},
	};
	console.log(JSON.stringify(report, null, 2));
	writeFileSync("client-version-watch.json", JSON.stringify(report));
	if (process.argv.includes("--write") && codex.bumpTo) {
		const file = resolve(import.meta.dirname, "../src/domain/guest-cli-pin.ts");
		const text = readFileSync(file, "utf8");
		const next = text.replace(
			`PINNED_CODEX_CLI_VERSION = "${PINNED_CODEX_CLI_VERSION}"`,
			`PINNED_CODEX_CLI_VERSION = "${codex.bumpTo}"`,
		);
		if (next === text) throw new Error("Could not find the Codex pin to move.");
		writeFileSync(file, next);
		console.log(`Moved the Codex pin to ${codex.bumpTo}.`);
	}
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) await main();
