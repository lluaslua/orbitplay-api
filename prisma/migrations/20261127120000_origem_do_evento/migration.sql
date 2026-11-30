-- Origem do evento: APP (registrado pelo tester), PLUGIN (telemetria do jogo) ou SYSTEM (gerado pela API).
ALTER TABLE "SessionEvent" ADD COLUMN "source" TEXT NOT NULL DEFAULT 'APP';
