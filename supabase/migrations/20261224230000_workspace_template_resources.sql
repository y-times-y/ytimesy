-- The machine size a project's template snapshot starts at, with the snapshot
-- it belongs to: {"snapshotId": "...", "cpu": 4, "memory": 8192, "storage": 16384}.
-- The spending check read it from the machine the snapshot was taken of, which
-- expires after 30 days unused: the project's chats could then never start.
-- Null (older templates) reads the machine once and fills it in.
alter table public.workspace add column if not exists template_resources jsonb;
