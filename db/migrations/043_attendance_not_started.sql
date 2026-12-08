-- RCH-2 gap AR-ATT1: the "has not started" alert was a post-mortem, not a reminder.
--
-- The handover proposes chasing anyone who has not started by **shift start + grace + 60 min**
-- — on a 09:30 shift with 15 minutes of grace that is about 10:45, while the day can still be
-- rescued. This build measured from shift *end* instead, and the default of 120 minutes put the
-- alert at roughly 19:30: an hour after everyone went home, which tells a manager only that a
-- day was lost. The column name said so plainly if you read it — `absent_after_minutes`, how
-- long after the shift before we call it an absence — and that is a different question from
-- when to send somebody a message.
--
-- So the column is renamed rather than reinterpreted. A number whose meaning changes under a
-- name that still describes the old meaning is how a setting quietly starts lying: the screen
-- would have gone on saying "minutes after the shift" while the code measured from the start.
--
-- Existing values are NOT carried over, and that is deliberate. A saved 120 meant 120 minutes
-- after the shift *ended*; read against the new base it would mean about four hours earlier in
-- the day, which is neither what the company chose nor what the handover asks for. Carrying a
-- number across a change of meaning is worse than resetting it, because nobody can see that it
-- moved. Every company therefore starts again at the handover's 60, and a company that wants
-- something else sets it on Reach → Attendance settings.
ALTER TABLE reach_settings RENAME COLUMN absent_after_minutes TO not_started_after_minutes;

ALTER TABLE reach_settings ALTER COLUMN not_started_after_minutes SET DEFAULT 60;

UPDATE reach_settings SET not_started_after_minutes = 60;

COMMENT ON COLUMN reach_settings.not_started_after_minutes IS
  'AR-ATT1: minutes past shift start + grace before a rep with no punch is worth chasing.';

ALTER TABLE reach_settings RENAME CONSTRAINT reach_settings_absent_after_minutes_check
  TO reach_settings_not_started_after_minutes_check;
