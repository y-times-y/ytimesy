/**
 * The recovery key's native dialogs (main process). Native message boxes have
 * no text field, so the key is shown, copied or saved to a file the person
 * chooses, and "saved it" is PROVEN by reading it back: from the clipboard
 * (after it was cleared, so it must come from where they saved it) or from the
 * file. The Electron surface is injected so the flow is tested without a UI.
 */
import { parseRecoveryKey } from "./crypto.ts";
import type { RecoveryDialogs } from "./setup.ts";

export type DialogSurface = {
	/** A message box: the index of the button pressed. */
	message(options: {
		message: string;
		detail: string;
		buttons: readonly string[];
	}): Promise<number>;
	/** The path the person chose to save to, or null. */
	saveFile(defaultName: string): Promise<string | null>;
	/** The path the person chose to read, or null. */
	openFile(): Promise<string | null>;
	readClipboard(): string | Promise<string>;
	writeClipboard(text: string): void | Promise<void>;
	clearClipboard(): void | Promise<void>;
	writeFile(path: string, text: string): void;
	readFile(path: string): string;
};

const KEY_PATTERN = /YTY1(?:-[A-Za-z2-7]{1,4})+/;
const keyIn = (text: string) => KEY_PATTERN.exec(text)?.[0] ?? text;

function sameKey(text: string, key: string) {
	try {
		return parseRecoveryKey(keyIn(text)).equals(parseRecoveryKey(key));
	} catch {
		return false;
	}
}

const EXPLANATION =
	"Your chats on this computer are encrypted. This key opens them if this computer's keychain is ever reset or you move to a new computer. Without the keychain or this key, they cannot be read, by anyone. ytimesy does not keep a copy.";

export function recoveryDialogs(surface: DialogSurface): RecoveryDialogs {
	return {
		async showNewKey(key) {
			let savedTo: string | null = null;
			let copied = false;
			let problem = "";
			for (;;) {
				const status = savedTo
					? `\n\nSaved to a file you chose.`
					: copied
						? "\n\nCopied to the clipboard."
						: "";
				const choice = await surface.message({
					message: "Save your recovery key",
					detail: `${key}\n\n${EXPLANATION}${status}${problem ? `\n\n${problem}` : ""}`,
					buttons: ["Copy to clipboard", "Save to a file…", "I have saved it"],
				});
				problem = "";
				if (choice === 0) {
					await surface.writeClipboard(key);
					copied = true;
				} else if (choice === 1) {
					const target = await surface.saveFile("ytimesy-recovery-key.txt");
					if (!target) continue;
					try {
						surface.writeFile(
							target,
							`ytimesy recovery key\n\n${key}\n\nKeep this file somewhere safe and private. Anyone who has it and your chat files can read your chats.\n`,
						);
						if (sameKey(surface.readFile(target), key)) savedTo = target;
						else problem = "The file could not be checked. Try another place.";
					} catch {
						problem = "That file could not be written. Try another place.";
					}
				} else {
					// The proof: the key must come back from where it was saved.
					if (sameKey(await surface.readClipboard(), key))
						await surface.clearClipboard();
					let again = "";
					for (;;) {
						const check = await surface.message({
							message: "Check your recovery key",
							detail: `${again ? `${again}\n\n` : ""}Copy the key from where you saved it, or choose the file you saved.`,
							buttons: [
								"Check my clipboard",
								"Choose the saved file…",
								"Go back",
							],
						});
						if (check === 2) break;
						let text = "";
						if (check === 0) text = await surface.readClipboard();
						else {
							const picked = await surface.openFile();
							if (!picked) continue;
							try {
								text = surface.readFile(picked);
							} catch {
								text = "";
							}
						}
						if (sameKey(text, key)) return true;
						again = "That is not your recovery key.";
					}
				}
			}
		},

		async showKeyLost(reason) {
			await surface.message({
				message: "Your local chats cannot be opened",
				detail: `The key file for the chats on this computer is ${reason === "missing" ? "missing" : "damaged"}, so they stay closed and untouched. Restore the "keys.json" file (or "keys.json.bak") from a backup into the chats folder, then restart ytimesy. Nothing was deleted, and no new key was made.`,
				buttons: ["OK"],
			});
		},

		async askRecoveryKey(problem) {
			for (;;) {
				const choice = await surface.message({
					message: "Enter your recovery key",
					detail: `${problem ? `${problem}\n\n` : ""}This computer's keychain no longer opens your local chats. Copy your recovery key and press Paste, or choose the file you saved it in.`,
					buttons: [
						"Paste from clipboard",
						"Choose the saved file…",
						"Not now",
					],
				});
				if (choice === 2) return null;
				if (choice === 0) return keyIn(await surface.readClipboard());
				const picked = await surface.openFile();
				if (!picked) continue;
				try {
					return keyIn(surface.readFile(picked));
				} catch {
					problem = "That file could not be read.";
				}
			}
		},
	};
}
