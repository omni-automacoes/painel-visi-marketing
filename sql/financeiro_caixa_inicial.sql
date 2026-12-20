-- Saldo inicial do caixa, usado na Visão geral do Financeiro.
-- Uma linha só: a partir de data_inicio o painel conta caixa e atrasos;
-- o que venceu antes fica de fora. Somente administradores leem e gravam.
begin;

create table public.financeiro_caixa_inicial (
  id            smallint      primary key default 1 check (id = 1),
  data_inicio   date          not null,
  saldo_inicial numeric(12,2) not null,
  atualizado_em timestamptz   not null default now()
);

alter table public.financeiro_caixa_inicial enable row level security;

revoke all on public.financeiro_caixa_inicial from anon;
grant select, insert, update on public.financeiro_caixa_inicial to authenticated;

create policy "Administradores gerenciam o saldo inicial"
  on public.financeiro_caixa_inicial
  for all to authenticated
  using (exists (
    select 1 from public.usuarios u
    where u.user_id = auth.uid() and u.user_cargo::text = 'Administrador'
  ))
  with check (exists (
    select 1 from public.usuarios u
    where u.user_id = auth.uid() and u.user_cargo::text = 'Administrador'
  ));

commit;
