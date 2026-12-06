-- Executar UMA vez como superutilizador (ou via IaC). Palavras-passe vêm do cofre de segredos.
-- psql -v owner_pw=... -v app_pw=... -f db/bootstrap-roles.sql
create role tx_owner login password :'owner_pw' nosuperuser nobypassrls;
create role tx_app   login password :'app_pw'   nosuperuser nobypassrls noinherit;
-- Extensões (como superutilizador, na base de dados da aplicação):
-- create extension if not exists citext;
-- create extension if not exists btree_gist;
