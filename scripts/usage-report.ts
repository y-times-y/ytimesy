/**
 * Read-only: the account's Cloudflare usage per UTC day against the per-user
 * budgets of docs/scale-100-power-users.md. See docs/usage-and-load-reports.md.
 *
 *   CLOUDFLARE_API_TOKEN=... CLOUDFLARE_ACCOUNT_ID=... \
 *     node --import tsx scripts/usage-report.ts [--days 7] [--users 100] [--month] [--worker-prefix ytimesy]
 *
 * The token needs Account Analytics read and Workers Scripts read.
 */
import {
	buildQuery,
	dayRange,
	formatDays,
	formatProjection,
	type GraphqlResponse,
	monthRange,
	parseNamespaces,
	parseUsage,
	projectMonth,
} from "./usage-report-lib";

function option(name: string, fallback: string) {
	const i = process.argv.indexOf(`--${name}`);
	return i >= 0 ? (process.argv[i + 1] ?? fallback) : fallback;
}
const token = process.env.CLOUDFLARE_API_TOKEN;
const account = process.env.CLOUDFLARE_ACCOUNT_ID;
if (!token || !account)
	throw new Error("Set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID.");
const users = Number(option("users", "100"));
const days = Number(option("days", "7"));
if (!(users > 0) || !(days > 0))
	throw new Error("--users and --days must be positive numbers.");
const prefix = option("worker-prefix", "ytimesy");
const headers = { authorization: `Bearer ${token}` };
const base = "https://api.cloudflare.com/client/v4";

const namespaces = await fetch(
	`${base}/accounts/${account}/workers/durable_objects/namespaces`,
	{ headers },
);
if (!namespaces.ok)
	throw new Error(`Namespace list failed: HTTP ${namespaces.status}`);
const classes = parseNamespaces(await namespaces.json());

const now = new Date();
const month = process.argv.includes("--month");
const range = month ? monthRange(now) : dayRange(now, days);
const { query, variables } = buildQuery(account, range.from, range.to);
const response = await fetch(`${base}/graphql`, {
	method: "POST",
	headers: { ...headers, "content-type": "application/json" },
	body: JSON.stringify({ query, variables }),
});
if (!response.ok)
	throw new Error(`GraphQL request failed: HTTP ${response.status}`);
const usage = parseUsage(
	(await response.json()) as GraphqlResponse,
	classes,
	prefix,
);
console.log(`UTC ${range.from} to ${range.to}\n`);
console.log(formatDays(usage, users));
if (month)
	console.log(`\n${formatProjection(projectMonth(usage, range.from))}`);
