-- Local-first chats, phase 3 (docs/design/local-first-chats.md, section 3.3):
-- the server keeps only a metadata record for a chat whose content lives on a
-- computer. Additive only. NOT applied by the agent that wrote it; the owner
-- runs it. Existing chats keep content_home='account' and are not migrated.
set local lock_timeout = '5s';

-- 1. Where a chat's content lives.
alter table public.agent_session
  add column if not exists content_home text not null default 'account'
    check (content_home in ('account', 'device'));
alter table public.api_turn
  add column if not exists content_home text not null default 'account'
    check (content_home in ('account', 'device'));

-- 2. Defence in depth: the server refuses content for a device chat, so a
--    writer that was missed fails loudly in tests and never leaks silently.
create or replace function public.refuse_device_content() returns trigger
language plpgsql as $$
declare home text;
begin
  if tg_table_name = 'agent_peer_inbox' then
    select s.content_home into home from public.agent_session s where s.id = new.recipient_id;
    if home = 'device' then
      if new.queued_send is not null then
        raise exception 'device chat content is not stored here' using errcode = 'P0001';
      end if;
    end if;
  elsif tg_table_name = 'agent_session_item' then
    select s.content_home into home from public.agent_session s where s.id = new.session_id;
    if home = 'device' then
      raise exception 'device chat content is not stored here' using errcode = 'P0001';
    end if;
  elsif tg_table_name = 'agent_task_command_receipt' then
    select s.content_home into home from public.agent_session s where s.id = new.parent_session_id;
    if home = 'device' then
      raise exception 'device chat content is not stored here' using errcode = 'P0001';
    end if;
  elsif tg_table_name = 'api_turn_message' then
    select t.content_home into home from public.api_turn t where t.id = new.turn_id;
    if home = 'device' then
      raise exception 'device chat content is not stored here' using errcode = 'P0001';
    end if;
  elsif tg_table_name = 'agent_session' then
    if new.content_home = 'device' and (
         new.items <> '[]'::jsonb or new.briefing is not null
         or new.task_prompt is not null or new.task_summary is not null
         or new.selected_branch is not null or new.base_branch is not null
         or new.working_branch is not null
         or not (new.title = 'New session' or new.title like 'Chat on %')) then
      raise exception 'device chat content is not stored here' using errcode = 'P0001';
    end if;
  elsif tg_table_name = 'api_turn' then
    if new.content_home = 'device' and (
         new.messages <> '[]'::jsonb
         or (jsonb_typeof(new.items) = 'array' and new.items <> '[]'::jsonb)
         or (jsonb_typeof(new.items) = 'object' and new.items <> '{}'::jsonb)) then
      raise exception 'device chat content is not stored here' using errcode = 'P0001';
    end if;
  end if;
  return new;
end $$;

create trigger agent_session_item_no_device_content
  before insert or update on public.agent_session_item
  for each row execute function public.refuse_device_content();
create trigger agent_task_command_receipt_no_device_content
  before insert or update on public.agent_task_command_receipt
  for each row execute function public.refuse_device_content();
create trigger agent_peer_inbox_no_device_content
  before insert or update on public.agent_peer_inbox
  for each row execute function public.refuse_device_content();
create trigger api_turn_message_no_device_content
  before insert or update on public.api_turn_message
  for each row execute function public.refuse_device_content();
create trigger agent_session_no_device_content
  before insert or update on public.agent_session
  for each row execute function public.refuse_device_content();
create trigger api_turn_no_device_content
  before insert or update on public.api_turn
  for each row execute function public.refuse_device_content();
