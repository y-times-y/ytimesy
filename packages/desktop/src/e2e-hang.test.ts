// The journeys' own waits: whatever stops answering, the journey ends by
// itself and says what it waited for (packages/desktop/e2e/deadline.ts and
// scripts/ademark/lib.ts). On 2026-12-23 one hung for vitest's whole 240 s
// and left nothing to read.
import { createServer, type Server } from "node:http";
import { type AddressInfo, createServer as tcpServer } from "node:net";
import { afterEach, expect, it } from "vitest";
import { WebSocketServer } from "ws";
import {
	Cdp,
	CdpNoAnswer,
	ownPorts,
	pageTarget,
} from "../../../scripts/ademark/lib";
import { withDeadline } from "../e2e/deadline";

const open: { close(): unknown }[] = [];
afterEach(() => {
	for (const server of open.splice(0)) server.close();
});
async function listening<T extends Server | ReturnType<typeof tcpServer>>(
	server: T,
) {
	open.push(server);
	await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
	return (server.address() as AddressInfo).port;
}
/** A page's debugger that answers only `1 + 1`. */
async function silentPage() {
	const page = new WebSocketServer({ port: 0, host: "127.0.0.1" });
	open.push(page);
	await new Promise((done) => page.once("listening", done));
	page.on("connection", (socket) =>
		socket.on("message", (data) => {
			const call = JSON.parse(String(data));
			if (call.params.expression === "1 + 1")
				socket.send(
					JSON.stringify({ id: call.id, result: { result: { value: 2 } } }),
				);
		}),
	);
	return `ws://127.0.0.1:${(page.address() as AddressInfo).port}`;
}

it("a page that never answers a call fails that call, naming it", async () => {
	const c = await Cdp.connect(await silentPage());
	expect(await c.eval("1 + 1")).toBe(2);
	const call = c.eval("window.ytimesyDesktop.chats.list()", true, 100);
	expect(c.unanswered().join()).toContain("chats.list()");
	const error = await call.catch((e: unknown) => e);
	expect(error).toBeInstanceOf(CdpNoAnswer);
	expect(String(error)).toMatch(/Runtime\.evaluate.*chats\.list\(\)/);
	expect(c.unanswered()).toEqual([]);
	c.close();
});

it("a call still open when the journey closes the page ends", async () => {
	const c = await Cdp.connect(await silentPage());
	const call = c.eval("never").catch((e: unknown) => String(e));
	c.close();
	expect(await call).toContain("closed");
});

it("a debugger that takes the connection and says nothing fails the connection", async () => {
	const port = await listening(tcpServer(() => undefined));
	await expect(Cdp.connect(`ws://127.0.0.1:${port}`, 200)).rejects.toThrow(
		/debugger.*did not open/,
	);
});

// Whose port it is comes from lsof, as the Mac journeys run.
it.skipIf(process.platform === "win32")(
	"an app whose list of pages never comes fails in time, saying so",
	async () => {
		const port = await listening(createServer(() => undefined));
		ownPorts.set(port, process.pid);
		await expect(pageTarget(port, 1500)).rejects.toThrow(
			/no page target.*did not answer/s,
		);
	},
	10_000,
);

it("a journey that hangs ends before the test's own limit, naming its step", async () => {
	await expect(
		withDeadline(
			new Promise(() => undefined),
			50,
			() => "waiting for the page",
		),
	).rejects.toThrow(/hung.*waiting for the page/);
	expect(await withDeadline(Promise.resolve(3), 50, () => "")).toBe(3);
});
