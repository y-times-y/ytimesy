-- Who each agent's message went to, and a digest of its words: a loop is a
-- burst into one chat or the same words again (src/domain/agent-exchange.ts),
-- where the hourly cap counted every message. Additive.
alter table public.agent_exchange_send
  add column if not exists to_id text,
  add column if not exists digest text;
