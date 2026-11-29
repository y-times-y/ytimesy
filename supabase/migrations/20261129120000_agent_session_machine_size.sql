-- A thread's own machine size (the Super agent chooses it per thread and may
-- change it when the job changes). Null: the project's size. Additive.
alter table public.agent_session add column if not exists machine_size text
  check (machine_size is null or machine_size in ('small','medium','large','extra-large'));
