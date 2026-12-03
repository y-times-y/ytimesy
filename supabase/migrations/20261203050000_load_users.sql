-- Synthetic load users (docs/testing-live.md): flagged test accounts named ytimesy-load-001 to -150 that
-- stand in for many users in a load test. The old unique index allowed one flagged row in the whole table,
-- which silently refused the load users. It now guards only the real test account, and a check keeps the
-- flag for exactly those reserved ids. Idempotent.
set local lock_timeout = '5s';

drop index if exists public.auth_user_single_test_account;
create unique index if not exists auth_user_single_test_account
  on public.auth_user (is_test_account)
  where is_test_account and id = 'ytimesy-test-account';

do $$
begin
  alter table public.auth_user
    add constraint auth_user_flag_reserved_ids
    check (not is_test_account or id = 'ytimesy-test-account' or id ~ '^ytimesy-load-[0-9]{3}$');
exception when duplicate_object then null;
end
$$;
