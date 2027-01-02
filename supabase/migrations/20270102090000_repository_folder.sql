-- A repository's folder on the project's machines keeps its first name when
-- the repository is renamed on GitHub: chats, checkpoints and templates hold
-- their work there. Null means the folder is the repository's current name.
-- Kept by the database, so no writer of full_name can forget it. Additive.
set local lock_timeout='5s';
alter table public.project_repository add column folder text;

create function public.keep_project_repository_folder() returns trigger language plpgsql set search_path=public as $$
begin
  if new.folder is null and split_part(new.full_name,'/',2) <> split_part(old.full_name,'/',2) then
    new.folder := split_part(old.full_name,'/',2);
  end if;
  return new;
end;
$$;
create trigger project_repository_folder before update of full_name on public.project_repository for each row execute function public.keep_project_repository_folder();
