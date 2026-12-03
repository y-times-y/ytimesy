/** Electron's side of the recovery-key dialogs (dialogs.ts has the flow; this has no logic worth testing). */
import fs from "node:fs";
import { clipboard, dialog } from "electron";
import type { DialogSurface } from "./dialogs.ts";

export function nativeDialogSurface(): DialogSurface {
	return {
		message: async ({ message, detail, buttons }) =>
			(
				await dialog.showMessageBox({
					type: "info",
					title: "ytimesy",
					message,
					detail,
					buttons: [...buttons],
					defaultId: 0,
					// Escape never skips: it presses the first button (copy / paste).
					cancelId: 0,
					noLink: true,
				})
			).response,
		saveFile: async (defaultName) => {
			const picked = await dialog.showSaveDialog({
				title: "Save your recovery key",
				defaultPath: defaultName,
			});
			return picked.canceled || !picked.filePath ? null : picked.filePath;
		},
		openFile: async () => {
			const picked = await dialog.showOpenDialog({
				title: "Choose the file with your recovery key",
				properties: ["openFile"],
			});
			return picked.canceled ? null : (picked.filePaths[0] ?? null);
		},
		readClipboard: () => clipboard.readText(),
		writeClipboard: (text) => clipboard.writeText(text),
		clearClipboard: () => clipboard.clear(),
		writeFile: (target, text) =>
			fs.writeFileSync(target, text, { mode: 0o600 }),
		readFile: (target) => fs.readFileSync(target, "utf8"),
	};
}
