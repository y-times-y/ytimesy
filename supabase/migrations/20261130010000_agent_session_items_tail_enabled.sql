-- Per-chat switch for the transcript tail (20261129240000_*).
--
-- A running turn writes its items to items_tail instead of rewriting the
-- chat's whole items array only for a chat whose items_tail_enabled is true
-- (or for every chat when YTIMESY_TRANSCRIPT_TAIL=all). Null, the value of
-- every chat today, means off: the writers behave exactly as before.
--
-- ADDITIVE: one nullable column with no default, so no table rewrite. Rolling
-- back is setting it null (or turning the env off); a chat with a live tail
-- finishes its turn and finalize folds it, or select
-- agent_session_fold_tail(id) folds any that is left.
set local lock_timeout = '5s';

alter table public.agent_session add column items_tail_enabled boolean;
