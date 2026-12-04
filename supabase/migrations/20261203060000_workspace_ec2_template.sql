-- A project's template image on the EC2 workspace hosts (src/domain/ec2-template.ts):
-- its name (derived from the project id) and when it was built. Chats of the
-- project start from it when a host holds it, else from the base image with a
-- normal checkout. Additive and idempotent; the code reads and writes these
-- columns inside a try, so it works (without templates) before this is applied.
set local lock_timeout = '5s';

alter table public.workspace add column if not exists ec2_template text;
alter table public.workspace add column if not exists ec2_template_built_at timestamptz;
