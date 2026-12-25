import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { chromium } from "playwright-core";
import { expect, it } from "vitest";
import { agentSecretsEnvFile } from "#/domain/project-secret";
import {
	BROWSER_INSPECTION_SOURCE,
	browserInspection,
	shownInspection,
} from "./browser-inspection";
import { withTurnSecrets } from "./turn-secrets";

/** Made up. */
const VALUE = "QZWXJKVB-LMNR";
const TURN_VALUE = "VKJQPZGH-TRWM";

const browserPath =
	process.env.YTIMESY_TEST_BROWSER_PATH ??
	(process.platform === "darwin"
		? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
		: chromium.executablePath());
const run = promisify(execFile);

it.skipIf(!existsSync(browserPath))(
	"inspects a real browser, reports failed assertions, and does not expose input values",
	async () => {
		const http = createServer((request, response) => {
			if (request.url?.startsWith("/ping")) {
				response.end("ok");
				return;
			}
			response.setHeader("Content-Type", "text/html");
			if (request.url === "/cut") {
				const at = (limit: number, secret: string) =>
					`${"x".repeat(limit - 6)}${secret}`;
				response.end(
					`<title>${at(1000, VALUE)}</title><p>${at(24_000, VALUE)}</p><button aria-label="${at(200, VALUE)}"></button><button aria-label="${at(200, TURN_VALUE)}"></button><script>setInterval(() => console.log("${at(1000, VALUE)}"), 100)</script>`,
				);
				return;
			}
			response.end(
				'<title>Fixture</title><h1>Ready</h1><input value="private-input-value"><button>Save</button><script>setInterval(() => { console.log("fixture-observation"); fetch("/ping?token=private-query-value"); }, 100)</script>',
			);
		});
		await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
		const address = http.address();
		if (!address || typeof address === "string")
			throw new Error("Fixture did not bind");
		const reserve = createNetServer();
		await new Promise<void>((resolve) =>
			reserve.listen(0, "127.0.0.1", resolve),
		);
		const debug = reserve.address();
		if (!debug || typeof debug === "string")
			throw new Error("Debug port did not bind");
		await new Promise<void>((resolve, reject) =>
			reserve.close((error) => (error ? reject(error) : resolve())),
		);
		const directory = mkdtempSync(join(tmpdir(), "inspection-"));
		const envPath = join(directory, "agent.env");
		writeFileSync(
			envPath,
			agentSecretsEnvFile([{ name: "TOKEN", value: VALUE, kind: "runtime" }]),
		);
		const browser = await chromium.launch({
			executablePath: browserPath,
			args: [
				`--remote-debugging-port=${debug.port}`,
				"--remote-debugging-address=127.0.0.1",
			],
		});
		try {
			const page = await browser.newPage();
			const url = `http://127.0.0.1:${address.port}/`;
			await page.goto(url);
			const output = await run(
				process.execPath,
				[
					"--input-type=module",
					"-e",
					BROWSER_INSPECTION_SOURCE.replace(
						"http://127.0.0.1:9222",
						`http://127.0.0.1:${debug.port}`,
					),
					process.cwd(),
					JSON.stringify({
						// Asked without the "/" Chrome reports: still the open page.
						url: url.replace(/\/$/, ""),
						observeMilliseconds: 300,
						assertions: [
							{ selector: "h1", expectedText: "Ready", visible: true },
							{ selector: "button", expectedText: "Wrong", visible: true },
						],
					}),
				],
				{ timeout: 20000 },
			);
			const result = browserInspection.parse(JSON.parse(output.stdout));
			expect(result.assertions.map((assertion) => assertion.passed)).toEqual([
				true,
				false,
			]);
			expect(
				result.console.some((entry) => entry.text === "fixture-observation"),
			).toBe(true);
			expect(result.network.some((entry) => entry.url.endsWith("/ping"))).toBe(
				true,
			);
			expect(output.stdout).not.toContain("private-input-value");
			expect(output.stdout).not.toContain("private-query-value");
			expect(page.isClosed()).toBe(false);

			await page.goto(`${url}cut`);
			const cut = await run(
				process.execPath,
				[
					"--input-type=module",
					"-e",
					BROWSER_INSPECTION_SOURCE.replace(
						"http://127.0.0.1:9222",
						`http://127.0.0.1:${debug.port}`,
					),
					process.cwd(),
					JSON.stringify({
						url: `${url}cut`,
						observeMilliseconds: 300,
						assertions: [],
					}),
				],
				{
					timeout: 20000,
					env: { ...process.env, YTIMESY_AGENT_SECRETS_ENV: envPath },
				},
			);
			// The machine knows one value, only the turn knows the other.
			expect(cut.stdout).not.toContain(VALUE.slice(0, 4));
			expect(cut.stdout).toContain(TURN_VALUE.slice(0, 4));
			const shown = withTurnSecrets([TURN_VALUE], () =>
				shownInspection(browserInspection.parse(JSON.parse(cut.stdout))),
			);
			expect(JSON.stringify(shown)).not.toContain(TURN_VALUE.slice(0, 4));
			expect(shown.truncated).toBe(true);
			expect(shown.snapshot.length).toBeGreaterThan(23_900);
			expect(shown.console.length).toBeGreaterThan(0);
			expect(shown.controls).toHaveLength(2);
		} finally {
			await browser.close();
			rmSync(directory, { recursive: true, force: true });
			await new Promise<void>((resolve, reject) =>
				http.close((error) => (error ? reject(error) : resolve())),
			);
		}
	},
	30000,
);
