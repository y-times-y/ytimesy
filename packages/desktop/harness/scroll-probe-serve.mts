// Temporary: serves long-chat.html only (no Electron), for a browser probe.
import path from "node:path";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import { createServer, type Plugin } from "vite";
const here = path.dirname(fileURLToPath(import.meta.url));
const stubs: Plugin = { name: "s", enforce: "pre", load(id) {
	const file = id.split("?")[0] ?? "";
	if (!/\.fn\.tsx?$/.test(file)) return null;
	const names = [...fs.readFileSync(file, "utf8").matchAll(/export\s+(?:async\s+)?(?:const|function|let)\s+(\w+)/g)].map((m) => m[1]);
	return [...new Set(names)].map((n) => `export const ${n} = () => Promise.reject(new Error('x'));`).join("\n") || "export {};";
} };
const vite = await createServer({ configFile: false, root: here, esbuild: { jsx: "automatic" },
	server: { port: 5298, strictPort: true, host: "127.0.0.1", fs: { allow: [path.resolve(here, "../../..")] } },
	resolve: { alias: [ { find: /^#\/(.*)$/, replacement: path.resolve(here, "../../../src/$1") }, { find: "@tanstack/react-start", replacement: path.join(here, "react-start.ts") } ] },
	plugins: [stubs], logLevel: "warn" });
await vite.listen();
console.log("ready");
