-- Function Flow v2 schema
--
-- Hierarchy: workspaces → projects → tabs → messages.
--   * A workspace is a loose, non-enforcing folder of projects.
--   * A project points at one local codebase (repo_path) and owns any number
--     of tabs.
--   * A tab is either a canvas (its flow document lives in `document` JSONB)
--     or a chat (its transcript lives in `messages`).
--   * A chat message may carry `diagrams` — an array of flow documents
--     rendered as mini canvases inside the message.
--
-- Run this whole file in the Supabase SQL editor of a fresh project, then set
-- VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY. The app detects the schema and
-- switches from localStorage automatically.

create extension if not exists pgcrypto;

drop table if exists public.messages cascade;
drop table if exists public.tabs cascade;
drop table if exists public.projects cascade;
drop table if exists public.workspaces cascade;

create table public.workspaces (
  id uuid primary key default gen_random_uuid(),
  name text not null default 'Workspace',
  created_at timestamptz not null default now()
);

create table public.projects (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid references public.workspaces (id) on delete set null,
  name text not null default 'Untitled project',
  repo_path text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.tabs (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete cascade,
  kind text not null check (kind in ('canvas', 'chat')),
  title text not null default 'Untitled',
  position integer not null default 0,
  document jsonb, -- canvas tabs only: the flow document (FLOW_JSON_SPEC.md)
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.messages (
  id uuid primary key default gen_random_uuid(),
  tab_id uuid not null references public.tabs (id) on delete cascade,
  role text not null check (role in ('user', 'assistant')),
  content text not null default '',
  diagrams jsonb not null default '[]'::jsonb, -- array of { name, summary, document }
  created_at timestamptz not null default now()
);

create index projects_workspace_idx on public.projects (workspace_id);
create index tabs_project_idx on public.tabs (project_id, position);
create index messages_tab_idx on public.messages (tab_id, created_at);

-- This is a single-user local tool talking through the anon key: enable RLS
-- with permissive policies. Tighten these if the project ever becomes shared.
alter table public.workspaces enable row level security;
alter table public.projects enable row level security;
alter table public.tabs enable row level security;
alter table public.messages enable row level security;

create policy "workspaces all" on public.workspaces for all using (true) with check (true);
create policy "projects all" on public.projects for all using (true) with check (true);
create policy "tabs all" on public.tabs for all using (true) with check (true);
create policy "messages all" on public.messages for all using (true) with check (true);
