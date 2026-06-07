# Function Flow App

This app stores workspaces and projects in Supabase and renders each project's
function-state document in React Flow.

## Setup

1. Install dependencies with `npm install`.
2. Copy `.env.example` to `.env.local`.
3. Start the app with `npm run dev`.

## Supabase

The app expects:

- `VITE_SUPABASE_URL`
- `VITE_SUPABASE_ANON_KEY`

The linked Supabase project now has:

- `public.workspaces`
- `public.projects`
