-- Run once, after schema.sql: moves winners to their next match.
create or replace function advance_winner() returns trigger language plpgsql as $$
begin
  if new.winner_next_match is not null and new.winner_entry is not null then
    if new.winner_next_slot = 'a' then
      update matches set entry_a = new.winner_entry where id = new.winner_next_match and entry_a is distinct from new.winner_entry;
    else
      update matches set entry_b = new.winner_entry where id = new.winner_next_match and entry_b is distinct from new.winner_entry;
    end if;
  end if;
  return new;
end $$;
create trigger match_advance after insert or update on matches for each row execute function advance_winner();
