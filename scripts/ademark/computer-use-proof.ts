// Computer use, end to end below the window: the real controller and service
// with the REAL helper app (started through launchd, as the app does), the
// approval dialog answered by a scripted list (the same answers the dev hook
// YTIMESY_DEV_COMPUTER_ANSWERS gives the app), and a throwaway data folder.
//
//   node --import tsx scripts/ademark/computer-use-proof.ts [helper.app]
//
// Without macOS permissions only the permission-free calls and the refusals
// are proved; the part that needs the person is listed at the end (and in
// docs/computer-use-review.md). Touches no port, database or keychain.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createComputerController } from "../../packages/desktop/src/computer/controller.ts";

const sourceDir = path.resolve(import.meta.dirname, "../../packages/desktop");
const userData = mkdtempSync(path.join(tmpdir(), "ytimesy-computer-proof-"));
const answers: ("once" | "chat" | "deny")[] = [];
const asked: string[] = [];
const banners: string[] = [];
let enabled = false;
const controller = createComputerController({
	platform: process.platform,
	packaged: false,
	resourcesPath: undefined,
	sourceDir,
	userData,
	getEnabled: () => enabled,
	setEnabled: (value) => {
		enabled = value;
	},
	confirm: async (request) => {
		asked.push(`${request.app.name}:${request.tier}`);
		return answers.shift() ?? "deny";
	},
	push: (event) => {
		if (event.kind === "banner")
			banners.push(
				event.banner.userControl
					? "user"
					: event.banner.agentActive
						? "agent"
						: "idle",
			);
	},
	openExternal: (url) => console.log("would open", url),
});

const results: Record<string, unknown> = {};
const check = (name: string, ok: boolean, detail?: unknown) => {
	results[name] = ok;
	console.log(`${ok ? "PASS" : "FAIL"} ${name}`, detail ?? "");
	if (!ok) process.exitCode = 1;
};
const text = (answer: { ok: boolean; result?: unknown; error?: string }) =>
	answer.ok ? JSON.stringify(answer.result) : (answer.error ?? "");

try {
	const status = controller.status();
	check("off by default", status.available && !status.enabled, status);
	const refused = await controller.service.call("c1", "t1", {
		tool: "computer_list_apps",
		args: {},
	});
	check("calls fail while off", !refused.ok, text(refused));

	await controller.setEnabled(true);
	const on = await controller.refreshPermissions();
	console.log("helper permissions:", JSON.stringify(on.permissions));
	console.log("permission line:", controller.permissionLine());

	controller.service.beginTurn("c1", "t1", "window");
	const list = await controller.service.call("c1", "t1", {
		tool: "computer_list_apps",
		args: {},
	});
	check("list_apps reaches the model", list.ok, text(list).slice(0, 120));
	check(
		"the list hides blocked apps",
		!/Keychain Access|System Settings|1Password/i.test(text(list)),
	);

	const blocked = await controller.service.call("c1", "t1", {
		tool: "computer_get_app_state",
		args: { app: "System Settings" },
	});
	answers.push("chat");
	check(
		"a blocked app is refused without asking",
		!blocked.ok && asked.length === 0,
		text(blocked),
	);
	answers.length = 0;

	answers.push("deny");
	const denied = await controller.service.call("c1", "t1", {
		tool: "computer_get_app_state",
		args: { app: "Finder" },
	});
	check(
		"Deny refuses",
		!denied.ok && asked.at(-1)?.startsWith("Finder"),
		text(denied),
	);

	answers.push("once");
	const once = await controller.service.call("c1", "t1", {
		tool: "computer_get_app_state",
		args: { app: "Finder" },
	});
	console.log("Allow once ->", text(once).slice(0, 160));
	check(
		"Allow once asked and ran (a permission error is fine here)",
		asked.length === 2,
	);

	controller.stop("c1");
	const stopped = await controller.service.call("c1", "t1", {
		tool: "computer_list_apps",
		args: {},
	});
	check("Stop refuses further calls", !stopped.ok, text(stopped));
	controller.handBack("c1");
	const back = await controller.service.call("c1", "t1", {
		tool: "computer_list_apps",
		args: {},
	});
	check("Hand back allows them again", back.ok, text(back).slice(0, 80));
	check(
		"the banner followed",
		banners.includes("user") && banners.includes("agent"),
		banners,
	);

	const audit = controller.audit();
	check(
		"the audit list has app, tool and outcome, no content",
		audit.length > 0 &&
			audit.every((entry) => !("content" in entry) && !!entry.app),
		audit.slice(0, 3),
	);
	controller.service.endTurn("c1", "t1");
} finally {
	await controller.shutdown();
	rmSync(userData, { recursive: true, force: true });
}
console.log(JSON.stringify(results, null, 2));
console.log(`
Owner steps for the permissioned part:
  1. sh packages/desktop/computer-tools/build.sh
  2. Run the desktop app, Settings > Computer use: turn it on.
  3. Allow "ytimesy Computer Tools" under Accessibility and Screen Recording (buttons open the panes).
  4. Ask a local chat to read Notes: approve once; try a password manager (refused); press Stop, then Hand back.`);
