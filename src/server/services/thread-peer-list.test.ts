import { readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import { beforeAll, expect, it, vi } from "vitest";

const db = new PGlite();
vi.mock("../adapters/database", () => ({ database: () => db }));

// Starting the database and loading the modules is not part of a test's 5 s.
beforeAll(async () => {
	await db.waitReady;
	await import("./thread-peer-read");
}, 60_000);

const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;

it("lists a project's other threads, newest first: no helper, Super agent, archived chat or other project", async () => {
	await db.exec(`create table agent_session(id uuid primary key, user_id text, project_id uuid, title text, turn_status text,
		parent_session_id uuid, agent_role text, chat_role text, archived_at timestamptz, updated_at timestamptz);
		insert into agent_session values
		('${id(1)}','u','${id(9)}','Self',null,null,null,null,null,now()),
		('${id(2)}','u','${id(9)}','Older',null,null,null,null,null,now() - interval '2 hours'),
		('${id(3)}','u','${id(9)}','Newer','running',null,null,null,null,now() - interval '1 hour'),
		('${id(4)}','u','${id(9)}','Super agent',null,null,null,'y2',null,now()),
		('${id(5)}','u','${id(9)}','Helper',null,'${id(1)}','writer',null,null,now()),
		('${id(6)}','u','${id(9)}','Archived',null,null,null,null,now(),now()),
		('${id(7)}','u','${id(8)}','Elsewhere',null,null,null,null,null,now()),
		('${id(8)}','other','${id(9)}','Not mine',null,null,null,null,null,now());`);
	const { otherThreads, readPeerThread } = await import("./thread-peer-read");
	expect(await otherThreads("u", id(9), id(1))).toEqual([
		{ id: id(3), title: "Newer", working: true },
		{ id: id(2), title: "Older", working: false },
	]);
	const list = await readPeerThread({
		userId: "u",
		projectId: id(9),
		selfId: id(1),
	});
	expect(list).toContain(`"Newer" (id ${id(3)}, working)`);
	expect(list).toContain(`"Older" (id ${id(2)}, idle)`);
	expect(list).not.toContain("No such thread");
});

it("remembers who a message went to and only a digest of its words", async () => {
	await db.exec(
		(
			await Promise.all(
				[
					"20261212130000_agent_exchange_send",
					"20261226120000_agent_exchange_receiver",
				].map((name) => readFile(`supabase/migrations/${name}.sql`, "utf8")),
			)
		)
			.join("\n")
			.replace(/revoke all[^;]*;/g, ""),
	);
	const { agentMessageDigest, agentSendsTo, recordAgentSend } = await import(
		"../adapters/agent-exchange-sends"
	);
	await recordAgentSend({
		userId: "u",
		senderId: "a",
		toId: "b",
		text: "Private words",
		exchangeId: "x1",
		hop: 1,
	});
	const [sent] = await agentSendsTo("u", "a", "b");
	expect(sent?.key).toBe(agentMessageDigest("private  words"));
	expect(Math.abs(Date.now() - (sent?.at ?? 0))).toBeLessThan(60_000);
	expect(await agentSendsTo("u", "a", "c")).toEqual([]);
	const { rows } = await db.query("select * from agent_exchange_send");
	expect(JSON.stringify(rows)).not.toContain("Private");
});
