import { Freestyle } from "freestyle";
import pg from "pg";

const fs = new Freestyle({ apiKey: process.env.FREESTYLE_API_KEY! });
let vms: any[] = [];
for (let offset = 0; ; offset += 100) {
	const p: any = await fs.vms.list({ limit: 100, offset } as never);
	vms = vms.concat(p.vms ?? []);
	if ((p.vms ?? []).length < 100) break;
}
const c = new pg.Client({
	connectionString: process.env.DATABASE_URL,
	ssl: { rejectUnauthorized: false },
});
await c.connect();
const ws = await c.query(
	"select w.id, w.provider_ref, w.status, p.name from workspace w left join project p on p.id=w.project_id",
);
const ss = await c.query(
	"select s.id, s.provider_ref, s.title, s.updated_at, s.turn_status, p.name as project from agent_session s left join project p on p.id=s.project_id where s.provider_ref is not null",
);
await c.end();
const byWs = new Map(ws.rows.map((r: any) => [r.provider_ref, r]));
const bySs = new Map<string, any[]>();
for (const r of ss.rows) {
	const a = bySs.get(r.provider_ref) ?? [];
	a.push(r);
	bySs.set(r.provider_ref, a);
}
for (const v of vms.sort((a, b) =>
	String(a.createdAt).localeCompare(String(b.createdAt)),
)) {
	const w = byWs.get(v.id);
	const s = bySs.get(v.id);
	const use = w
		? `TEMPLATE project=${w.name ?? "?"} (${w.status})`
		: s
			? `CHAT ${s.map((x: any) => `${x.project}/${x.title}/${x.id.slice(0, 8)}/${String(x.updated_at.toISOString()).slice(0, 10)}`).join(" | ")}`
			: "UNREFERENCED";
	console.log(
		v.id,
		String(v.state).padEnd(8),
		String(v.createdAt ?? "").slice(0, 10),
		String(v.slug ?? "")
			.slice(0, 32)
			.padEnd(32),
		use,
	);
}
process.exit(0);
