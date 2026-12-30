/** The permission panel's page (permission-guide.html): says a drag began, and shows the step it is told. */
import { ipcRenderer } from "electron";
import { CHANNELS } from "../channels.ts";

window.addEventListener("DOMContentLoaded", () => {
	document.getElementById("tile")?.addEventListener("dragstart", (event) => {
		// The system's own drag takes over, with the app as the file.
		event.preventDefault();
		ipcRenderer.send(CHANNELS.guideDrag);
	});
	document
		.getElementById("close")
		?.addEventListener("click", () => ipcRenderer.send(CHANNELS.guideClose));
});
ipcRenderer.on(CHANNELS.guideSay, (_event, value: unknown) => {
	const { step } = value as { step?: unknown };
	document.documentElement.dataset.step = step === "allowed" ? step : "drag";
});
