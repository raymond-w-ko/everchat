-- Deletes one tenant, with all its chats and every row of them, for ever
-- (packages/mariadb/AGENTS.md, "The deletion of a chat or a tenant"). An
-- administrator runs it, as a user with SELECT and DELETE on `everchat_tenant`
-- and `everchat_chat`, in the schema that the client names: the store's
-- user `everchat` has no such right. It may run while the host serves the
-- tenant's chats.
--
-- The tenant's UUID is in the variable `@everchat_tenant`, set in the
-- client's same session, for example
--
--   mariadb --init-command="set @everchat_tenant = '<the tenant's UUID>'" <schema> < deletetenant.sql
--
-- It prints one line: the tenant is deleted, or no tenant has that UUID and
-- nothing changed (the variable not set, or a text that is no UUID, too).
--
-- Each chat goes in a transaction of its own, then the tenant with any chat
-- made since: a write of the host may wait for that transaction
-- (deletechat.sql says which), and a host whose write waits as long as its
-- lease loses the lease. So a failure can leave the tenant with some of its
-- chats, each whole: run it again. The mariadb client reads the word
-- `delimiter`, which is not SQL: another client needs its own way.
--
-- The references do the work (`on delete cascade`), so their check is
-- turned on.
set foreign_key_checks = 1;
set @everchat_id = if(
  @everchat_tenant regexp '^[0-9A-Fa-f]{8}(-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}$',
  unhex(replace(@everchat_tenant, '-', '')),
  null
);
delimiter //
begin not atomic
  for chat in (select id from everchat_chat where tenant = @everchat_id) do
    start transaction;
    delete from everchat_chat where id = chat.id;
    commit;
  end for;
end //
delimiter ;
start transaction;
delete from everchat_tenant where id = @everchat_id;
set @everchat_deleted = row_count();
commit;
select if(
  @everchat_deleted = 1,
  concat('deleted the tenant ', @everchat_tenant, ' and all its chats'),
  concat('nothing changed: no tenant has the UUID ', coalesce(@everchat_tenant, '(@everchat_tenant is not set)'))
) as result;
