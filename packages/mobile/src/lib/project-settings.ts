import type { RequestedSecret } from "#/domain/secret-request";
import { compactRelativeAge } from "#/domain/sidebar-chats";
import { VM_NETWORK_CHOICES } from "#/domain/vm-network-policy";
import type { ProjectSettings } from "@/stores/project-settings";

type Setup = ProjectSettings["setup"];

/** One word for the settings row; empty until it has been read. */
export function setupWord(setup: Setup) {
	if (setup === undefined) return "";
	if (!setup) return "Not set up";
	if (setup.build?.status === "running") return "Setting up";
	if (setup.build?.status === "failed" || setup.status === "failed")
		return "Failed";
	return setup.status === "ready" ? "Ready" : "Setting up";
}

/** The same in a sentence, as the web says it, and when. */
export function setupLine(setup: NonNullable<Setup>, now = Date.now()) {
	const { build } = setup;
	const ago = (at: string | null | undefined) => {
		const age = at ? compactRelativeAge(at, now) : "";
		return !age || age === "now" ? "just now" : `${age} ago`;
	};
	if (build?.status === "failed")
		return {
			title: build.rebuild
				? "Last rebuild failed. Still using the previous setup."
				: "Setup failed",
			when: `Failed ${ago(build.completedAt)}`,
		};
	if (build?.status === "running")
		return {
			title: build.rebuild ? "Rebuilding" : "Setting up",
			when: `Started ${ago(build.startedAt)}`,
		};
	if (setup.status === "failed") return { title: "Setup failed", when: null };
	if (setup.status !== "ready") return { title: "Setting up", when: null };
	return {
		title: "Environment ready",
		when: build ? `Built ${ago(build.completedAt)}` : null,
	};
}

export const networkWord = (network: ProjectSettings["network"]) =>
	VM_NETWORK_CHOICES.find(({ id }) => id === network?.mode)?.name ?? "";

/** As the server stores it: MY_KEY, whatever was typed for the gaps. */
export const secretNameTyped = (text: string) =>
	text.toUpperCase().replace(/[\s-]/g, "_");

/** What the card in a thread says it asks for. */
export function secretsCardTitle(secrets: readonly RequestedSecret[]) {
	const renews = secrets.every(({ replace }) => replace);
	if (secrets.length === 1)
		return renews ? "The agent needs a new value" : "The agent needs a secret";
	return `The agent needs ${secrets.length} ${renews ? "new values" : "values"}`;
}

/** Where the values go; a plain setting can be read in the agent's output. */
export function secretsCardNote(secrets: readonly RequestedSecret[]) {
	const where = secrets.some(({ secretKind }) => secretKind === "runtime")
		? "Saved encrypted to project settings."
		: "Saved to project settings, visible in output.";
	return secrets.length > 1 ? `${where} Empty fields are skipped.` : where;
}
