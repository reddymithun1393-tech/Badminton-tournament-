# 6th Cross Smashers setup

1. Install Node.js (current LTS).
2. Create a project at supabase.com.
3. In its SQL Editor, run all of `supabase/schema.sql`, then all of `supabase/upgrade.sql` (once each).
4. Authentication: turn off new sign-ups, then add a confirmed user for each organiser.
5. For each organiser, run:

       insert into organisers (user_id, name)
       select id, 'Your name' from auth.users where email = 'you@example.com';

6. Copy `.env.example` to `.env`; add your project URL and publishable key (never the secret key).
7. Run `npm install`, then `npm run dev`.

Players are matched by name, so give two different people different names.
