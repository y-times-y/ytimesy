-- Local-first chats, phase 3 (docs/design/local-first-chats.md, section 3.3):
-- the server keeps only a metadata record for a chat whose content lives on a
-- computer. Additive only. NOT applied by the agent that wrote it; the owner
-- runs it. Existing chats keep content_home='account' and are not migrated.
--
-- Cost and locks. agent_session and api_turn are hot, and the triggers below
-- fire for every user's writes, flag on or off, so they are built to be cheap:
--   * agent_session and api_turn: a row trigger with a WHEN clause, so a row
--     whose content_home is 'account' never calls the function at all.
--   * the four tables that hold content of a chat in ANOTHER table (items,
--     receipts, inbox, turn messages): a statement trigger with a transition
--     table, so a bulk write does one indexed lookup join per statement, not a
--     plpgsql call plus a primary-key lookup per row.
-- The new columns are added bare (constant default, metadata only; an inline
-- check would scan the table under ACCESS EXCLUSIVE) and their checks NOT
-- VALID; 20261203030100_content_home_validate.sql validates them without
-- blocking writes. Apply this file BEFORE the Worker that selects content_home
-- (api-turns.ts reads it on every turn).
set local lock_timeout = '5s';
set local statement_timeout = '30s';

-- 1. Where a chat's content lives.
alter table public.agent_session
  add column if not exists content_home text not null default 'account';
alter table public.api_turn
  add column if not exists content_home text not null default 'account';
alter table public.agent_session
  drop constraint if exists agent_session_content_home_check;
alter table public.agent_session
  add constraint agent_session_content_home_check
    check (content_home in ('account', 'device')) not valid;
alter table public.api_turn
  drop constraint if exists api_turn_content_home_check;
alter table public.api_turn
  add constraint api_turn_content_home_check
    check (content_home in ('account', 'device')) not valid;

-- 2. Defence in depth: the server refuses content for a device chat, so a
--    writer that was missed fails loudly in tests and never leaks silently.
--    Same error for every table: 'device chat content is not stored here'.

-- Row-level: only called for a row of a device chat (see the WHEN clauses).
create or replace function public.refuse_device_session_content() returns trigger
language plpgsql as $$
begin
  if new.items <> '[]'::jsonb or new.briefing is not null
     or new.task_prompt is not null or new.task_summary is not null
     or new.selected_branch is not null or new.base_branch is not null
     or new.working_branch is not null
     or not (new.title = 'New session' or new.title like 'Chat on %') then
    raise exception 'device chat content is not stored here' using errcode = 'P0001';
  end if;
  return new;
end $$;

create or replace function public.refuse_device_turn_content() returns trigger
language plpgsql as $$
begin
  if new.messages <> '[]'::jsonb
     or (jsonb_typeof(new.items) = 'array' and new.items <> '[]'::jsonb)
     or (jsonb_typeof(new.items) = 'object' and new.items <> '{}'::jsonb) then
    raise exception 'device chat content is not stored here' using errcode = 'P0001';
  end if;
  return new;
end $$;

-- Statement-level (transition table new_rows): one lookup per statement.
create or replace function public.refuse_device_item_content() returns trigger
language plpgsql as $$
begin
  if exists (select 1 from new_rows n join public.agent_session s on s.id = n.session_id
             where s.content_home = 'device') then
    raise exception 'device chat content is not stored here' using errcode = 'P0001';
  end if;
  return null;
end $$;

create or replace function public.refuse_device_receipt_content() returns trigger
language plpgsql as $$
begin
  if exists (select 1 from new_rows n join public.agent_session s on s.id = n.parent_session_id
             where s.content_home = 'device') then
    raise exception 'device chat content is not stored here' using errcode = 'P0001';
  end if;
  return null;
end $$;

create or replace function public.refuse_device_inbox_content() returns trigger
language plpgsql as $$
begin
  -- Only a queued message is content; other inbox rows carry none.
  if exists (select 1 from new_rows n join public.agent_session s on s.id = n.recipient_id
             where n.queued_send is not null and s.content_home = 'device') then
    raise exception 'device chat content is not stored here' using errcode = 'P0001';
  end if;
  return null;
end $$;

create or replace function public.refuse_device_turn_message_content() returns trigger
language plpgsql as $$
begin
  if exists (select 1 from new_rows n join public.api_turn t on t.id = n.turn_id
             where t.content_home = 'device') then
    raise exception 'device chat content is not stored here' using errcode = 'P0001';
  end if;
  return null;
end $$;

-- The old single-function version (a per-row call that dispatched on the table
-- name) is dropped once its triggers are replaced. Idempotent: drop then create.
drop trigger if exists agent_session_item_no_device_content on public.agent_session_item;
drop trigger if exists agent_task_command_receipt_no_device_content on public.agent_task_command_receipt;
drop trigger if exists agent_peer_inbox_no_device_content on public.agent_peer_inbox;
drop trigger if exists api_turn_message_no_device_content on public.api_turn_message;
drop trigger if exists agent_session_no_device_content on public.agent_session;
drop trigger if exists api_turn_no_device_content on public.api_turn;
drop trigger if exists agent_session_item_no_device_content_insert on public.agent_session_item;
drop trigger if exists agent_session_item_no_device_content_update on public.agent_session_item;
drop trigger if exists agent_task_command_receipt_no_device_content_insert on public.agent_task_command_receipt;
drop trigger if exists agent_task_command_receipt_no_device_content_update on public.agent_task_command_receipt;
drop trigger if exists agent_peer_inbox_no_device_content_insert on public.agent_peer_inbox;
drop trigger if exists agent_peer_inbox_no_device_content_update on public.agent_peer_inbox;
drop trigger if exists api_turn_message_no_device_content_insert on public.api_turn_message;
drop trigger if exists api_turn_message_no_device_content_update on public.api_turn_message;
drop function if exists public.refuse_device_content();

-- Transition tables cannot be shared by an insert-and-update trigger: one each.
create trigger agent_session_item_no_device_content_insert
  after insert on public.agent_session_item
  referencing new table as new_rows
  for each statement execute function public.refuse_device_item_content();
create trigger agent_session_item_no_device_content_update
  after update on public.agent_session_item
  referencing new table as new_rows
  for each statement execute function public.refuse_device_item_content();
create trigger agent_task_command_receipt_no_device_content_insert
  after insert on public.agent_task_command_receipt
  referencing new table as new_rows
  for each statement execute function public.refuse_device_receipt_content();
create trigger agent_task_command_receipt_no_device_content_update
  after update on public.agent_task_command_receipt
  referencing new table as new_rows
  for each statement execute function public.refuse_device_receipt_content();
create trigger agent_peer_inbox_no_device_content_insert
  after insert on public.agent_peer_inbox
  referencing new table as new_rows
  for each statement execute function public.refuse_device_inbox_content();
create trigger agent_peer_inbox_no_device_content_update
  after update on public.agent_peer_inbox
  referencing new table as new_rows
  for each statement execute function public.refuse_device_inbox_content();
create trigger api_turn_message_no_device_content_insert
  after insert on public.api_turn_message
  referencing new table as new_rows
  for each statement execute function public.refuse_device_turn_message_content();
create trigger api_turn_message_no_device_content_update
  after update on public.api_turn_message
  referencing new table as new_rows
  for each statement execute function public.refuse_device_turn_message_content();

create trigger agent_session_no_device_content
  before insert or update on public.agent_session
  for each row when (new.content_home = 'device')
  execute function public.refuse_device_session_content();
create trigger api_turn_no_device_content
  before insert or update on public.api_turn
  for each row when (new.content_home = 'device')
  execute function public.refuse_device_turn_content();
