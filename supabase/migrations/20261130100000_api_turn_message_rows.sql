-- A turn's model history grows by rows, not by rewriting the whole array.
--
-- api_turn.messages (jsonb, up to 3 MB) was rewritten whole by every
-- checkpoint (5 MB of WAL per checkpoint on a long chat). It stays the
-- turn's BASE: the messages the turn started with (what the send copied from
-- the turn it continues, or the first whole write). The turn's later messages
-- are rows of api_turn_message from `messages_cut` on; the base's messages
-- from position messages_cut on are superseded by them. The history is
--
--   messages[0 .. messages_cut) || (rows at positions >= messages_cut, in order)
--
-- (api_turn_effective_messages), or `messages` itself while messages_cut is
-- null. A checkpoint writes only the messages after the part it has already
-- saved: the cost depends on what the step added, not on the history's length.
-- A writer with no knowledge of what is saved (a resumed turn) still writes the
-- whole array once, which also clears the rows.
--
-- ADDITIVE: one new table, one nullable column (no default, no table rewrite),
-- three functions. Rows delete with their turn.
set local lock_timeout = '5s';

create table public.api_turn_message (
 turn_id uuid not null references public.api_turn(id) on delete cascade,
 position integer not null check (position >= 0),
 message jsonb not null,
 primary key (turn_id, position)
);
alter table public.api_turn_message enable row level security;
revoke all on public.api_turn_message from anon, authenticated;

alter table public.api_turn add column messages_cut integer;

-- The turn's whole model history.
create function public.api_turn_effective_messages(t public.api_turn)
 returns jsonb language sql stable as $$
 select case when t.messages_cut is null then t.messages else
  coalesce((
   select jsonb_agg(x.e order by x.n)
   from jsonb_array_elements(t.messages) with ordinality x(e, n)
   where x.n <= t.messages_cut
  ), '[]'::jsonb) || coalesce((
   select jsonb_agg(m.message order by m.position)
   from public.api_turn_message m
   where m.turn_id = t.id and m.position >= t.messages_cut
  ), '[]'::jsonb)
 end
$$;

-- The number of messages in the turn's history, without reading them.
create function public.api_turn_message_count(t public.api_turn)
 returns integer language sql stable as $$
 select case when t.messages_cut is null then
   case when jsonb_typeof(t.messages) = 'array' then jsonb_array_length(t.messages) else 0 end
  else t.messages_cut + (
   select count(*)::integer from public.api_turn_message m
   where m.turn_id = t.id and m.position >= t.messages_cut)
 end
$$;

-- The first position at which `new_messages` (the whole list) differs from the
-- turn's saved history (jsonb equality: key order does not matter), or the
-- shorter length when one is a prefix of the other. A writer that does not know
-- what its process already saved asks the database once instead of rewriting
-- the whole history.
create function public.api_turn_first_difference(t public.api_turn, new_messages jsonb)
 returns integer language sql stable as $$
 with saved as (select public.api_turn_effective_messages(t) as m)
 select coalesce((
  select min(a.n)::integer - 1
  from jsonb_array_elements(new_messages) with ordinality a(e, n)
  left join (select e, n from saved, jsonb_array_elements(saved.m) with ordinality x(e, n)) b on b.n = a.n
  where b.e is distinct from a.e
 ), least(jsonb_array_length(new_messages), (select jsonb_array_length(m) from saved)))
$$;

-- Replaces the turn's messages from position `from_position` on with the
-- messages of `tail` that lie at or after it (`tail`'s first message is
-- message number `tail_offset`; 0 for a whole list). With from_position 0 the
-- caller wrote the whole array and only the rows are cleared. The caller sets
-- messages_cut to least(its current cut, from_position) in the same statement,
-- under the turn's fenced update.
create function public.api_turn_write_messages(
 turn uuid, from_position integer, tail jsonb, tail_offset integer
) returns integer
 language plpgsql as $$
begin
 delete from public.api_turn_message
  where turn_id = turn and position >= from_position;
 if from_position > 0 then
  insert into public.api_turn_message(turn_id, position, message)
  select turn, tail_offset + n.o - 1, n.m
  from jsonb_array_elements(tail) with ordinality n(m, o)
  where tail_offset + n.o > from_position;
 end if;
 return from_position;
end $$;

revoke all on function public.api_turn_write_messages(uuid, integer, jsonb, integer) from public, anon, authenticated;
