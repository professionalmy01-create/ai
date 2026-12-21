# AIRE frontend

## Environment

Copy `.env.example` to `.env.local` and configure:

- `VITE_SUPABASE_URL`: Supabase project URL.
- `VITE_SUPABASE_ANON_KEY`: Supabase publishable key (or legacy anon key).
- `VITE_API_BASE_URL`: FastAPI API base URL.

Only a Supabase publishable/anon key belongs in browser configuration. Never put a service-role or secret key in a `VITE_*` variable.

## Development

```bash
npm install
npm run dev
```

Supabase Auth handles sign-up, email confirmation, sign-in, persisted sessions, and sign-out. The app protects dashboard routes and redirects signed-out users to `/login`.
