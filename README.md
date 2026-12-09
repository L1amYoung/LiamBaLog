# BA Inbox (web)

Static front end of BA Inbox: daily briefs, to-dos and a Teams knowledge base, read from Supabase after sign-in.

- No data lives in this repo. `config.js` holds the Supabase project URL and the publishable key, which are public
  by design: every table is protected by row level security (own rows only, optional IP allowlist).
- The jobs that write the briefs and the database schema live in a separate private repo.
