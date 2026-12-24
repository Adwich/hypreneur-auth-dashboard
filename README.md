# hypreneur-auth-dashboard

Standalone auth app for:

- `auth.hypreneur.space`
- shared SSR Supabase auth across `*.hypreneur.space`
- portal resolution between `client.hypreneur.space` and `admin.hypreneur.space`

## Current Scope

Implemented initial foundation:

- SSR Supabase client setup
- shared cookie-domain support
- password login
- forgot-password request
- update-password flow
- update-email flow
- auth callback route
- unprovisioned account handling
- logout route
- portal resolver wiring through `public.auth_resolve_portal()`

## Required Env Vars

Create `.env.local` with:

```bash
SUPABASE_URL=
SUPABASE_ANON_KEY=
NEXT_PUBLIC_AUTH_URL=http://localhost:3000
NEXT_PUBLIC_CLIENT_APP_URL=http://localhost:3001
NEXT_PUBLIC_ADMIN_APP_URL=http://localhost:3002
AUTH_COOKIE_DOMAIN=.hypreneur.space
```

Production values should point to:

- `https://auth.hypreneur.space`
- `https://client.hypreneur.space`
- `https://admin.hypreneur.space`

## The new admin app (admin v2)

`hypreneur-admin-app` has no sign-in of its own: it reuses the normal admin sign-in. While it is served from its own
origin the cookie on `.hypreneur.space` can't reach it, so it sends people to `/api/portal-handoff/admin-v2?state=…&from=<its address>`
(from any other address of it: sent to `ADMIN_V2_APP_URL` first, without a token):

- signed in with the admin cookie and holding the `admin` portal: back to `<ADMIN_V2_APP_URL>/auth/finalize` with the
  access token (about an hour) in the URL fragment. The refresh token never leaves: shared, it would sign people out
  of both dashboards. The new app turns the access token into a session of its own.
- not signed in: `/login?portal=admin-v2` (same cookie as `portal=admin`), then back to the new app.

`ADMIN_V2_APP_URL` (server only, optional) is the only address it ever answers to. Unset: `/access-denied`.

## Tests

`npm run build && npm test`: the built app against a small stand-in for Supabase, no network and no key needed.

## Notes

- `auth_resolve_portal()` must exist in Supabase before the full redirect flow works.
- Invite and admin user-management orchestration is intentionally not in this repo yet.
- This auth app now reads Supabase URL and publishable key from server-only env vars.
- The dashboards still use browser Supabase clients today, so removing `NEXT_PUBLIC_*`
  from those apps requires a broader server-only data access refactor.
