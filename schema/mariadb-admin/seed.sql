-- The rows of the shared list `everchat_kind`: the ids and names of `KINDS`
-- (packages/core/src/store.ts), as SQLite's schema inserts them. An
-- administrator runs this after the tables, in the schema that the client
-- names. It can run again: it adds each row whose id and name are both
-- missing, and changes no row that is there, with no error. Not `insert
-- ignore` (it cuts a text with no error), not `replace`, not an upsert.
insert into everchat_kind (id, name)
select seed.id, seed.name
from (
  select 1 as id, 'user' as name
  union all select 2, 'asst'
  union all select 3, 'tool'
  union all select 4, 'echo'
  union all select 5, 'work'
  union all select 6, 'note'
  union all select 7, 'late'
  union all select 8, 'wake'
) as seed
where not exists (select 1 from everchat_kind as kind where kind.id = seed.id or kind.name = seed.name);

-- The one row of the lease of the deployment, `everchat_lease`: id 1, no
-- owner, epoch 0, and until 0, so that the first process takes it at once
-- (epoch 1), and the name of the stage that this schema belongs to, which
-- must be the `stage` of the host's config. The store's user may not insert
-- the row, nor update the name (grants.sql).
--
-- The administrator gives the name in the variable `@everchat_stage`, in
-- the client's same session, for example
--
--   mariadb --init-command="set @everchat_stage = 'acme_dev'" <schema> < seed.sql
--
-- There is no default: with the variable not set, or empty, the row is
-- refused (error 1048, the column `stage` cannot be null). It can run
-- again: it adds the row only when the table has none, and changes no row
-- that is there, so another name in the variable then changes nothing. To
-- change the name (a database copied from another stage):
--
--   update everchat_lease set stage = 'acme_qa' where id = 1;
insert into everchat_lease (id, owner, epoch, until, stage)
select 1, '', 0, 0, nullif(@everchat_stage, '') from dual
where not exists (select 1 from everchat_lease);
