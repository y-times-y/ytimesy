-- The desktop app asks "Let ytimesy learn from my cloud chats" the first time
-- the person uses a cloud agent, not at onboarding. The answer is stored where
-- the account's training choice already lives (training_consent) and its audit
-- event, with a new source, so an account that answered on the web is not asked
-- again. Additive and inert: it only widens two check constraints; nothing
-- reads the new value until the app code that ships with it runs.
alter table training_consent drop constraint if exists training_consent_source_check;
alter table training_consent add constraint training_consent_source_check
  check (source in ('settings','onboarding','cloud-first-use'));

alter table training_consent_event drop constraint if exists training_consent_event_source_check;
alter table training_consent_event add constraint training_consent_event_source_check
  check (source in ('settings','onboarding','account-deletion','cloud-first-use'));
