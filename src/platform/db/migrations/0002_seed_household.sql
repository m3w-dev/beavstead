-- Seed the single household this deployment serves.
-- households_single rejects any second row; ON CONFLICT keeps a re-run of the
-- seed harmless.
insert into households (name) values ('Home') on conflict do nothing;
