-- Bônus de bug sem confirmação do jogo/plug-in só é pago quando o estúdio aprova a sessão (auditoria M-06).
ALTER TABLE "Participation" ADD COLUMN IF NOT EXISTS "bugBonusWithheld" BOOLEAN NOT NULL DEFAULT false;
