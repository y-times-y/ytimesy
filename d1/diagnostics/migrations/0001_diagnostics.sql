-- Crash and error diagnostics (docs/diagnostics.md). D1 database `diagnostics`.
-- Content-free: every column is a count, a time, a version or one of the
-- allowlisted event fields (src/domain/diagnostics-event.ts). Apply with
-- `wrangler d1 migrations apply diagnostics --config wrangler.web.jsonc`, or
-- through `scripts/infra.ts` (Alchemy applies this folder on deploy).

create table issues (
	fingerprint text primary key,
	surface text not null,
	type text not null,
	error_class text not null,
	-- The first own frame ("dist/main.cjs:runTurn"), for the list.
	top_frame text not null default '',
	first_seen integer not null,
	last_seen integer not null,
	count integer not null default 0,
	last_version text not null,
	last_os text not null,
	-- The last event as JSON (already scrubbed), shown on the issue page.
	sample text not null
);
create index issues_last_seen on issues (last_seen desc);

create table issue_daily (
	fingerprint text not null,
	day text not null,
	version text not null,
	count integer not null default 0,
	primary key (fingerprint, day, version)
);

create table issue_hourly (
	fingerprint text not null,
	hour text not null,
	count integer not null default 0,
	primary key (fingerprint, hour)
);

create table installs (
	install_id text primary key,
	first_seen integer not null,
	last_seen integer not null,
	last_version text not null
);

-- Fixed-window counters for the per-install, per-network and global limits.
create table rate_limits (
	key text not null,
	window integer not null,
	count integer not null default 0,
	primary key (key, window)
);

-- One row per stored minidump (the file itself is in R2, 30-day lifecycle).
create table minidumps (
	object_key text primary key,
	uploaded_at integer not null,
	install_id text not null,
	version text not null,
	surface text not null,
	bytes integer not null
);
create index minidumps_uploaded_at on minidumps (uploaded_at desc);
