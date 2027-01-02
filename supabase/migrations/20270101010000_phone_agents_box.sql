-- The phones that keep one quiet notification of what every agent is doing
-- (src/domain/phone-agents.ts). Off for apps that do not know it. Additive.
alter table phone_push_device add column working boolean not null default false;
