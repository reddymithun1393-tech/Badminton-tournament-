-- 6th Cross Smashers database. Run once in the Supabase SQL Editor.
begin;

create table organisers (
  user_id uuid primary key references auth.users(id) on delete cascade,
  name text not null
);

create table players (
  id uuid primary key default gen_random_uuid(),
  full_name text not null check (btrim(full_name) <> ''),
  institution text,
  created_at timestamptz not null default now()
);

create table tournaments (
  id uuid primary key default gen_random_uuid(),
  name text not null check (btrim(name) <> ''),
  held_on date not null,
  status text not null default 'draft' check (status in ('draft','active','completed')),
  completed_at timestamptz
);

create table events (
  id uuid primary key default gen_random_uuid(),
  tournament_id uuid not null references tournaments on delete cascade,
  name text not null,
  category text not null check (category in ('singles','doubles')),
  format text not null check (format in ('single_elimination','double_elimination','round_robin','group_knockout')),
  qualifiers_per_group int not null default 2 check (qualifiers_per_group > 0),
  rules jsonb not null default '[]',
  unique (tournament_id, name)
);

create table entries (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references events on delete cascade,
  seed int check (seed > 0),
  unique (event_id, seed),
  unique (id, event_id)
);

create table entry_players (
  entry_id uuid not null,
  event_id uuid not null,
  player_id uuid not null references players,
  slot int not null check (slot in (1,2)),
  primary key (entry_id, slot),
  unique (event_id, player_id),
  foreign key (entry_id, event_id) references entries (id, event_id) on delete cascade
);

create table matches (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references events on delete cascade,
  stage text not null check (stage in ('round_robin','group','knockout','winners','losers','final','reset')),
  group_no int,
  round_no int not null,
  position int not null,
  entry_a uuid,
  entry_b uuid,
  status text not null default 'waiting' check (status in ('waiting','on_court','finished')),
  result_type text check (result_type in ('normal','walkover','retirement','bye')),
  score_a int check (score_a between 0 and 30),
  score_b int check (score_b between 0 and 30),
  winner_entry uuid,
  winner_next_match uuid references matches on delete set null,
  winner_next_slot text check (winner_next_slot in ('a','b')),
  loser_next_match uuid references matches on delete set null,
  loser_next_slot text check (loser_next_slot in ('a','b')),
  version int not null default 1,
  foreign key (entry_a, event_id) references entries (id, event_id),
  foreign key (entry_b, event_id) references entries (id, event_id),
  check (entry_a <> entry_b),
  check (status <> 'on_court' or (entry_a is not null and entry_b is not null)),
  constraint valid_result check (coalesce(
    case
      when status <> 'finished' then
        result_type is null and score_a is null and score_b is null and winner_entry is null
      when result_type = 'bye' then
        score_a is null and score_b is null
        and num_nonnulls(entry_a, entry_b) = 1 and winner_entry = coalesce(entry_a, entry_b)
      else
        entry_a is not null and entry_b is not null
        and winner_entry = case when score_a > score_b then entry_a else entry_b end
        and score_a <> score_b
        and greatest(score_a, score_b) = least(30, greatest(21, least(score_a, score_b) + 2))
        and (result_type <> 'walkover' or (greatest(score_a, score_b) = 21 and least(score_a, score_b) = 0))
    end, false))
);

create table settings (
  id boolean primary key default true check (id),
  title_points int not null default 100,
  runner_up_points int not null default 50,
  match_win_points int not null default 10,
  participation_points int not null default 10,
  table_win_points int not null default 2,
  table_loss_points int not null default 0
);
insert into settings default values;

-- A singles entry has one player.
create function check_entry_size() returns trigger language plpgsql as $$
begin
  if new.slot = 2 and (select category from events where id = new.event_id) = 'singles' then
    raise exception 'A singles entry can have only one player';
  end if;
  return new;
end $$;
create trigger entry_size before insert or update on entry_players
  for each row execute function check_entry_size();

-- Block busy players, and bump the version used to detect overwrites.
create function guard_match() returns trigger language plpgsql as $$
begin
  if new.status = 'on_court' then
    perform pg_advisory_xact_lock(6);
    if exists (
      select 1 from matches m
      join entry_players busy on busy.entry_id in (m.entry_a, m.entry_b)
      join entry_players mine on mine.player_id = busy.player_id
      where m.status = 'on_court' and m.id <> new.id
        and mine.entry_id in (new.entry_a, new.entry_b)
    ) then
      raise exception 'A player in this match is already on court';
    end if;
  end if;
  if tg_op = 'UPDATE' then new.version := old.version + 1; end if;
  return new;
end $$;
create trigger match_guard before insert or update on matches
  for each row execute function guard_match();

-- Only listed organisers can read or change anything.
create function is_organiser() returns boolean
language sql stable security definer set search_path = public as
$$ select exists (select 1 from organisers where user_id = auth.uid()) $$;

do $$
declare t text;
begin
  foreach t in array array['organisers','players','tournaments','events','entries','entry_players','matches','settings'] loop
    execute format('alter table %I enable row level security', t);
    execute format('revoke all on %I from anon, authenticated', t);
    if t = 'organisers' then
      execute format('grant select on %I to authenticated', t);
      execute format('create policy organisers_read on %I for select to authenticated using (is_organiser())', t);
    else
      execute format('grant select, insert, update, delete on %I to authenticated', t);
      execute format('create policy organisers_all on %I for all to authenticated using (is_organiser()) with check (is_organiser())', t);
    end if;
  end loop;
end $$;

commit;
