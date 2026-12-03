"use strict";
const { contextBridge, ipcRenderer } = require("electron");
contextBridge.exposeInMainWorld("ytimesyDesktop", {
	chats: {
		page: (route, limit, parse) => ipcRenderer.invoke("page", { route, limit, parse }),
		onProgress: (fn) => ipcRenderer.on("progress", (_e, ev) => fn(ev)),
		stream: (count) => ipcRenderer.invoke("stream", { count }),
		done: (data) => ipcRenderer.invoke("done", data),
	},
});
