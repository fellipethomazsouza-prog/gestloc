-- LocaGest · mensagens do WhatsApp (gravadas pela função "whats"; só a locadora lê)
create table if not exists public.whats_msgs (
  id bigint generated always as identity primary key,
  wa_id text unique,
  chat text not null,
  telefone text,
  nome text,
  texto text,
  de_mim boolean not null default false,
  lida boolean not null default false,
  enviado_por text,
  quando timestamptz not null default now()
);
create index if not exists whats_msgs_quando on public.whats_msgs (quando desc);
alter table public.whats_msgs enable row level security;
revoke all on public.whats_msgs from anon;
drop policy if exists "locadora le whats" on public.whats_msgs;
create policy "locadora le whats" on public.whats_msgs for select to authenticated using (public.meu_papel() = 'locadora');
drop policy if exists "locadora marca lida" on public.whats_msgs;
create policy "locadora marca lida" on public.whats_msgs for update to authenticated using (public.meu_papel() = 'locadora') with check (public.meu_papel() = 'locadora');
select 'ok' as resultado;
