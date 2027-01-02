-- The iPhone that shows the box of every agent on its Lock Screen
-- (src/domain/phone-agents.ts): the address Apple gave that box. Null for no
-- box, and for Android. Additive.
alter table phone_push_device add column live_token text
  check (length(live_token) between 32 and 400 and live_token ~ '^[0-9a-f]+$');
