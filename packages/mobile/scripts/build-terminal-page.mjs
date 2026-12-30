// Puts the terminal's page, xterm and all, into one string the app carries:
// nothing is loaded from the network. Runs after every install.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";

const { resolve } = createRequire(import.meta.url);
const read = (path) => readFileSync(path, "utf8");
const script = (path) =>
	`<script>${read(path)
		.replace(/\/\/# sourceMappingURL=.*/g, "")
		.replaceAll("</script", "<\\/script")}</script>`;
const page = `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">
<style>${read(resolve("@xterm/xterm/css/xterm.css"))}
html,body{margin:0;height:100%;overflow:hidden;background:#0A0A0A;-webkit-user-select:none;user-select:none;-webkit-tap-highlight-color:transparent}
#terminal{position:absolute;inset:4px 8px}</style></head><body><div id="terminal"></div>
${script(resolve("@xterm/xterm"))}${script(resolve("@xterm/addon-fit"))}${script(new URL("terminal-page.js", import.meta.url))}
</body></html>`;
const out = new URL("../src/generated/", import.meta.url);
mkdirSync(out, { recursive: true });
writeFileSync(
	new URL("terminal-page.ts", out),
	`// Made by scripts/build-terminal-page.mjs\nexport const TERMINAL_PAGE: string = ${JSON.stringify(page)};\n`,
);
