-- What a paired computer offers (docs/local-execution.md): the providers it
-- has a login for, a plan's model ids and the folders its owner allowed, as
-- the desktop app last reported them with its heartbeat. The web composer
-- lists them so a chat can start on an online computer from any browser, and
-- the server checks a new chat's folder and model against them. Provider ids,
-- model ids and folder paths only: never a key or a login. Null until the app
-- reports (an older app never does).
set local lock_timeout = '5s';

alter table public.local_device
  add column if not exists capabilities jsonb
    check (capabilities is null or (
      jsonb_typeof(capabilities) = 'object'
      and pg_column_size(capabilities) <= 65536
    ));
