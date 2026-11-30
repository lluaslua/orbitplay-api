-- Teto de e-mails com código por conta (janela de 1 h): reemitir não devolve as tentativas já gastas.
ALTER TABLE "EmailVerification"
  ADD COLUMN IF NOT EXISTS "issuedCount" INTEGER NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS "windowStart" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
