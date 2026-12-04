-- A user who had acted in the platform console could never be deleted: the
-- actor_id foreign key's "on delete set null" is an UPDATE, which the
-- append-only trigger on platform_audit_log refuses. Keep actor_id as a plain
-- uuid, like org_id and target_user_id; actor_email already keeps the row
-- readable after the account is gone.
alter table platform_audit_log drop constraint if exists platform_audit_log_actor_id_fkey;
