-- The rights of the store's one user, `everchat`, on EverChat's tables of
-- the schema that the client names (docs/schema.html, section 1, "Append
-- only where the memory needs it"; docs/design.md, "The database"). An
-- administrator runs this after the tables, as a user that may grant, once
-- the user is there (`create user everchat identified by ...`: the
-- password is the deployment's, never in a file). A deployment whose user
-- has another name runs it with that name in place of `everchat`. It can
-- run again: a grant that the user has changes nothing.
--
-- Each table by its name: no right on the schema (`on <schema>.*`), so the
-- user reads and writes no table that is not EverChat's, and makes, alters
-- and drops none. Every table gets select and insert, but the shared list
-- of kinds, which the seed fills (select only). No table but the log of
-- diagnostics gets delete (the delete of a chat's old lines at its
-- launch): the log of a chat (messages, their images, nodes, events), the
-- shared lists and the approvals are kept for ever, and a delete of a
-- tenant, a chat, a launch, a head, a turn, a call or an image would
-- reach them through a cascade. Without delete, no `replace` either. An
-- update is a right on the columns that change only, on the eight tables
-- whose rows change: no update moves a row to another chat or changes its
-- key, and the others refuse every update. The lease's one row is the
-- seed's (seed.sql): the user reads it and updates it, and inserts none.
grant select, insert on everchat_tenant to everchat;
grant select, insert on everchat_pick to everchat;
grant select on everchat_kind to everchat;
grant select, insert, update (pick, goal, draft, taken, seq, wakeups, updated) on everchat_chat to everchat;
grant select, insert, update (ended, why) on everchat_launch to everchat;
grant select, insert on everchat_head to everchat;
grant select, insert, update (status, ended, why) on everchat_turn to everchat;
grant select, insert on everchat_turn_item to everchat;
grant select, insert, update (status, output, size, shown, pgid, ended) on everchat_call to everchat;
grant select, insert on everchat_msg to everchat;
grant select, insert on everchat_image to everchat;
grant select, insert on everchat_msg_image to everchat;
grant select, insert on everchat_node to everchat;
grant select, insert, update (parts, batch, updated) on everchat_view to everchat;
grant select, insert on everchat_usage to everchat;
grant select, insert, delete on everchat_log to everchat;
grant select, insert on everchat_event to everchat;
grant select, insert, update (status, who, answer, answered, output, ended, msg, updated) on everchat_approval to everchat;
grant select, insert, update (due, slot, pending, missed, fired, last_turn, settled, failed, stopped, why, stop_call, updated) on everchat_wake to everchat;
grant select, update (owner, epoch, until) on everchat_lease to everchat;
