-- Correções manuais do demonstrativo mensal do Financeiro.
-- Uma linha por mês corrigido; coluna vazia (null) = usa o cálculo automático.
-- Não altera receitas nem despesas. Somente administradores leem e gravam.
begin;

create table public.financeiro_demonstrativo_ajustes (
  mes           text          primary key check (mes ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  entradas      numeric(12,2) check (entradas >= 0),
  saidas        numeric(12,2) check (saidas >= 0),
  inadimplencia numeric(5,2)  check (inadimplencia between 0 and 100),
  atualizado_em timestamptz   not null default now()
);

alter table public.financeiro_demonstrativo_ajustes enable row level security;

revoke all on public.financeiro_demonstrativo_ajustes from anon;
grant select, insert, update on public.financeiro_demonstrativo_ajustes to authenticated;

create policy "Administradores gerenciam os ajustes do demonstrativo"
  on public.financeiro_demonstrativo_ajustes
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
