-- Deletes one chat, with every row of it in every table, for ever
-- (packages/mariadb/AGENTS.md, "The deletion of a chat or a tenant"). An
-- administrator runs it, as a user with SELECT and DELETE on `everchat_chat`,
-- in the schema that the client names: the store's user `everchat` has no
-- such right. It may run while the host serves the chat.
--
-- The chat's UUID (its id outside, as the backend knows it) is in the
-- variable `@everchat_chat`, set in the client's same session, for example
--
--   mariadb --init-command="set @everchat_chat = '<the chat's UUID>'" <schema> < deletechat.sql
--
-- It prints one line: the chat is deleted, or no chat has that UUID and
-- nothing changed (the variable not set, or a text that is no UUID, too).
-- One transaction: a failure leaves the chat whole, and it can run again.
--
-- While it runs, a write of the host into this chat waits, and so may one
-- into the chat whose rows are just before this one's (InnoDB locks the
-- gap between them). The other chats go on. A host whose write waits as
-- long as its lease (30 s by default) loses the lease and ends, so delete a
-- very large chat while no host runs, or when nobody writes.
--
-- The references do the work (`on delete cascade`), so their check is
-- turned on.
set foreign_key_checks = 1;
set @everchat_id = if(
  @everchat_chat regexp '^[0-9A-Fa-f]{8}(-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}$',
  unhex(replace(@everchat_chat, '-', '')),
  null
);
start transaction;
delete from everchat_chat where uuid = @everchat_id;
set @everchat_deleted = row_count();
commit;
select if(
  @everchat_deleted = 1,
  concat('deleted the chat ', @everchat_chat),
  concat('nothing changed: no chat has the UUID ', coalesce(@everchat_chat, '(@everchat_chat is not set)'))
) as result;
