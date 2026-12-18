-- LocaGest · pretendentes à locação (análise de risco). Só a locadora lê; o pretendente envia pela função "pretendente".
create table if not exists public.pretendentes (
  id uuid primary key default gen_random_uuid(),
  token text unique not null,
  status text not null default 'convite',   -- convite | enviado | aprovado | recusado
  nome_convite text,
  telefone text,
  empresa text,
  dados jsonb not null default '{}'::jsonb,
  arquivos jsonb not null default '{}'::jsonb,
  analise jsonb,
  config jsonb,
  criado_por text,
  criado timestamptz not null default now(),
  enviado_em timestamptz
);
alter table public.pretendentes enable row level security;
revoke all on public.pretendentes from anon;
drop policy if exists "locadora pretendentes" on public.pretendentes;
create policy "locadora pretendentes" on public.pretendentes for all to authenticated
  using (public.meu_papel() = 'locadora') with check (public.meu_papel() = 'locadora');
-- arquivos (CNH, comprovante, certidões) em pasta privada
insert into storage.buckets (id, name, public) values ('pretendentes', 'pretendentes', false) on conflict (id) do nothing;
alter table public.pretendentes add column if not exists config jsonb;
select 'ok' as resultado;
