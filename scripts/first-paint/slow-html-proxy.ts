// Diagnostics only: a proxy in front of the local Worker that sends each HTML
// response in small chunks with a pause between them, as a slow network or a
// busy edge would. Layout that depends on the whole document being parsed
// (a list that grows, a container sized by its last child) shifts when the
// first paint happens between two chunks.
//   node --import tsx scripts/first-paint/slow-html-proxy.ts --port 8841 --listen 8941 --chunk 4096 --pause 30
import { createServer } from "node:http";
import { parseArgs } from "node:util";

const { values } = parseArgs({
	options: {
		port: { type: "string", default: "8841" },
		listen: { type: "string", default: "8941" },
		chunk: { type: "string", default: "4096" },
		pause: { type: "string", default: "30" },
	},
});
const chunk = Number(values.chunk);
const pause = Number(values.pause);
createServer(async (request, response) => {
	const upstream = await fetch(
		`http://127.0.0.1:${values.port}${request.url}`,
		{ headers: { "accept-encoding": "identity" } },
	);
	const headers: Record<string, string> = {};
	upstream.headers.forEach((value, key) => {
		if (
			!["content-length", "content-encoding", "transfer-encoding"].includes(key)
		)
			headers[key] = value;
	});
	response.writeHead(upstream.status, headers);
	const body = Buffer.from(await upstream.arrayBuffer());
	if (!(headers["content-type"] ?? "").includes("text/html")) {
		response.end(body);
		return;
	}
	for (let at = 0; at < body.length; at += chunk) {
		response.write(body.subarray(at, at + chunk));
		await new Promise((resolve) => setTimeout(resolve, pause));
	}
	response.end();
}).listen(Number(values.listen), "127.0.0.1", () =>
	console.log(`proxy on ${values.listen}`),
);
