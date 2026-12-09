/**
 * The computer ('device') turn columns that production SQL reads and writes
 * (supabase/migrations/20261121200000_local_devices.sql and the content_home columns of 20261203030000_content_home.sql). That migration needs
 * public.auth_user and local_device, so tests that build their own minimal
 * schema add just these columns. Idempotent, and a no-op for a missing table.
 */
export const LOCAL_DEVICE_COLUMNS_SQL = `
alter table if exists agent_session add column if not exists execution_place text not null default 'cloud';
alter table if exists agent_session add column if not exists device_id uuid;
alter table if exists agent_session add column if not exists device_folder text;
alter table if exists api_turn add column if not exists device_id uuid;
alter table if exists agent_session add column if not exists content_home text not null default 'account';
alter table if exists api_turn add column if not exists content_home text not null default 'account';
`;
