import { PGlite } from "@electric-sql/pglite";
import { expect, it, vi } from "vitest";

const db = new PGlite();
vi.mock("../adapters/database", () => ({ database: () => db }));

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
	const { otherThreads } = await import("./thread-peer-read");
	expect(await otherThreads("u", id(9), id(1))).toEqual([
		{ id: id(3), title: "Newer", working: true },
		{ id: id(2), title: "Older", working: false },
	]);
});
