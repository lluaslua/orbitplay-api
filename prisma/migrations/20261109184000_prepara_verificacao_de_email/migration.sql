-- Reconcilia bancos que já tinham a tabela criada pela migração antiga "20261127212645_verificacao_de_email"
-- (hoje substituída pelas migrações 20261109184715 e 20261130120000). Em banco novo não há tabela e nada acontece.
-- Só havia códigos de cadastro ainda abertos: quem estiver no meio do cadastro pede "Reenviar código".
DROP TABLE IF EXISTS "EmailVerification";
