-- A project that is a folder on the user's computer (desktop app): no GitHub
-- repository, no installation, no cloud workspace. Additive and inert: every
-- existing row stays kind 'repository'; nothing writes a 'folder' row until the
-- desktop app's "Open a folder" step exists in a deployed build.
--
-- The folder itself never reaches the server: local_folder_id is a random
-- opaque handle (docs/design/local-first-chats.md, "opaque folder ids"); the
-- path and the mapping to it stay on the computer.
--
-- repository_id and installation_id become nullable only for folder rows (the
-- check keeps them required for every repository row). repository_set_key is
-- set to 'folder:<id>' on a folder row, so sync_primary_project_repository
-- (which only fires for the empty key) does not try to copy a null repository.
alter table public.project alter column repository_id drop not null;
alter table public.project alter column installation_id drop not null;
alter table public.project
  add column if not exists kind text not null default 'repository'
    check (kind in ('repository', 'folder'));
alter table public.project add column if not exists local_folder_id text;
alter table public.project
  add constraint project_kind_shape check (
    (kind = 'repository' and repository_id is not null and installation_id is not null)
    or (kind = 'folder' and repository_id is null and installation_id is null
        and local_folder_id is not null)
  ) not valid;
create unique index if not exists project_local_folder
  on public.project(user_id, local_folder_id) where local_folder_id is not null;
