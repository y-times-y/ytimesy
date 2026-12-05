import { PGlite } from "@electric-sql/pglite";
import {
	afterAll,
	beforeAll,
	beforeEach,
	describe,
	expect,
	it,
	vi,
} from "vitest";
import { orphanVmSweepEnabled, vmHasOwner } from "./orphan-vm-sweep";

const holder = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock("../database", () => ({ database: () => holder }));

const CHAT = "11111111-2222-3333-4444-555555555555";
const SLUG = "ytimesy-ag-1111111122223333";
const WORKSPACE = "99999999-8888-7777-6666-555555555555";
let db: PGlite;

beforeAll(async () => {
	db = new PGlite();
	await db.exec(`
	 create table agent_session(id uuid primary key, provider_ref text, turn_status text, status text, updated_at timestamptz not null default now());
	 create table workspace(id uuid primary key, provider_ref text);
	 create table environment_build(provider_ref text);
	 create table workspace_retention(vm_id text);
	 create table infrastructure_vm_admission(slug text, vm_id text);`);
	holder.query.mockImplementation(async (sql: string, values: unknown[]) =>
		db.query(sql, values),
	);
});
afterAll(() => db.close());
beforeEach(async () => {
	await db.exec(
		"delete from agent_session; delete from workspace; delete from environment_build; delete from workspace_retention; delete from infrastructure_vm_admission;",
	);
});

const chat = (providerRef: string | null, age = "0 seconds") =>
	db.query(
		`insert into agent_session(id,provider_ref,turn_status,status,updated_at) values($1,$2,'idle','starting', now() - $3::interval)`,
		[CHAT, providerRef, age],
	);

describe("which machines have an owner", () => {
	it("is on unless YTIMESY_ORPHAN_VM_SWEEP=off", () => {
		expect(orphanVmSweepEnabled({} as NodeJS.ProcessEnv)).toBe(true);
		expect(
			orphanVmSweepEnabled({ YTIMESY_ORPHAN_VM_SWEEP: "on" } as never),
		).toBe(true);
		expect(
			orphanVmSweepEnabled({ YTIMESY_ORPHAN_VM_SWEEP: "off" } as never),
		).toBe(false);
	});

	it("a usage admission row alone is not an owner", async () => {
		await db.query("insert into infrastructure_vm_admission values($1,'vm-1')", [
			SLUG,
		]);
		expect(await vmHasOwner({ id: "vm-1", slug: SLUG })).toBe(false);
	});

	it("a chat, template, build or retention row that names the machine owns it", async () => {
		await chat("vm-1");
		expect(
			await vmHasOwner({ id: "vm-1", slug: "ytimesy-ag-ffffffffffffffff" }),
		).toBe(true);
		await db.query("insert into workspace values($1,'vm-2')", [WORKSPACE]);
		expect(await vmHasOwner({ id: "vm-2", slug: "x" })).toBe(true);
		await db.query("insert into environment_build values('vm-3')");
		expect(await vmHasOwner({ id: "vm-3", slug: "x" })).toBe(true);
		await db.query("insert into workspace_retention values('vm-4')");
		expect(await vmHasOwner({ id: "vm-4", slug: "x" })).toBe(true);
	});

	it("a machine of a deleted chat has no owner", async () => {
		expect(await vmHasOwner({ id: "vm-1", slug: SLUG })).toBe(false);
	});

	it("a machine whose chat went to another machine (EC2) has no owner", async () => {
		await chat("ec2-host-1");
		expect(await vmHasOwner({ id: "vm-1", slug: SLUG })).toBe(false);
	});

	it("a machine the chat has not recorded yet is kept: a draft's copy or a turn mid-create", async () => {
		await chat(null);
		expect(await vmHasOwner({ id: "vm-1", slug: SLUG })).toBe(true);
		expect(await vmHasOwner({ id: "vm-1r", slug: `${SLUG}-r2` })).toBe(true);
	});

	it("a chat idle and unbound for more than a day no longer holds a machine", async () => {
		await chat(null, "25 hours");
		expect(await vmHasOwner({ id: "vm-1", slug: SLUG })).toBe(false);
	});

	it("a running turn keeps the machine of its slug", async () => {
		await chat("other");
		await db.query("update agent_session set turn_status='running'");
		expect(await vmHasOwner({ id: "vm-1", slug: SLUG })).toBe(true);
	});

	it("a template workspace still being built keeps its machine", async () => {
		await db.query("insert into workspace values($1,null)", [WORKSPACE]);
		expect(
			await vmHasOwner({ id: "vm-1", slug: `ytimesy-ws-${WORKSPACE}` }),
		).toBe(true);
		await db.query("update workspace set provider_ref='vm-other'");
		expect(
			await vmHasOwner({ id: "vm-1", slug: `ytimesy-ws-${WORKSPACE}` }),
		).toBe(false);
	});
});
