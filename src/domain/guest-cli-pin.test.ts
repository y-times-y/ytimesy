import { expect, it } from "vitest";
import {
	claudeAgentSdkInstallScript,
	claudeAgentSdkOnBox,
	PINNED_CLAUDE_AGENT_SDK_VERSION,
	PINNED_CODEX_CLI_VERSION,
	pinnedCodexInstallCommand,
} from "./guest-cli-pin";

it("refreshes official npm metadata when an old tools image lacks the pinned SDK release", () => {
	for (const root of [true, false]) {
		const script = claudeAgentSdkInstallScript(root);
		expect(script).toContain(
			`@anthropic-ai/claude-agent-sdk@${PINNED_CLAUDE_AGENT_SDK_VERSION}`,
		);
		expect(script).toContain(
			"--prefer-online --registry=https://registry.npmjs.org",
		);
		expect(script).not.toContain("--prefer-offline");
	}
});

it("installs on a runner box without sudo, under the service user's own home", () => {
	// infra/claude-runner-box/bootstrap.sh: the service user has no sudo and
	// runs with NoNewPrivileges, and /opt belongs to root.
	const box = claudeAgentSdkOnBox("/var/lib/ytimesy-runner");
	expect(box.module).toContain(
		`/var/lib/ytimesy-runner/.ytimesy/claude-agent-sdk/${PINNED_CLAUDE_AGENT_SDK_VERSION}/`,
	);
	expect(box.installScript).not.toContain("sudo");
	expect(box.installScript).toContain(
		`@anthropic-ai/claude-agent-sdk@${PINNED_CLAUDE_AGENT_SDK_VERSION}`,
	);
	expect(box.installScript).not.toMatch(/(mkdir|rm|mv|--prefix)[^\n]* \/opt/);
});

it("installs exactly the pinned Codex CLI release", () => {
	expect(pinnedCodexInstallCommand()).toBe(
		`curl -fsSL https://chatgpt.com/codex/install.sh | sh -s -- --release ${PINNED_CODEX_CLI_VERSION}`,
	);
});

it("identifies as a Codex client new enough for GPT-6.3 Astra", () => {
	// ChatGPT's plan catalog lists gpt-6.3-astra only for clients at 0.177.0 or
	// newer (read live on 2026-12-11); an older pin hides it from the picker.
	const [major, minor] = PINNED_CODEX_CLI_VERSION.split(".").map(Number);
	expect(major === 0 && (minor ?? 0) >= 177).toBe(true);
});
