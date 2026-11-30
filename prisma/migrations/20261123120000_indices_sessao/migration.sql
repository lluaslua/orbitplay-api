-- Lista de sessões ordena por submittedAt; contagem de BUG e heatmap filtram por (participationId, type, label).
CREATE INDEX "Session_submittedAt_idx" ON "Session"("submittedAt");

CREATE INDEX "SessionEvent_participationId_type_label_idx" ON "SessionEvent"("participationId", "type", "label");
