/**
 * What local chats need on the user's computer, and where to get it: shown
 * in Settings › This computer when the desktop app did not find it, so
 * nobody has to know about PATHs or terminals to fix it.
 */

export type RequirementPlatform = "darwin" | "win32" | "linux" | string;

export function gitInstallHelp(platform: RequirementPlatform) {
	if (platform === "darwin")
		return {
			url: "https://git-scm.com/download/mac",
			hint: "Install Git (on a Mac, the Xcode Command Line Tools include it), then check again.",
		};
	if (platform === "win32")
		return {
			url: "https://git-scm.com/download/win",
			hint: "Install Git for Windows with its default options (it includes Git Bash, which runs the agent's commands), then check again.",
		};
	return {
		url: "https://git-scm.com/download/linux",
		hint: "Install Git with your system's package manager, then check again.",
	};
}

export const CLAUDE_CODE_INSTALL_URL =
	"https://docs.claude.com/en/docs/claude-code/setup";
