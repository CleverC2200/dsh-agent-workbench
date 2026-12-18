CREATE TABLE IF NOT EXISTS data_service.sap_turnover_snapshot (
  plant text NOT NULL,
  sku text NOT NULL,
  batch_id uuid NOT NULL,
  business_day date NOT NULL,
  state text NOT NULL CHECK (state IN ('running','ready','failed','checking','confirmed','unknown')),
  code text,
  owned boolean NOT NULL DEFAULT false,
  frozen_at timestamptz,
  actor text NOT NULL,
  details jsonb NOT NULL,
  revision bigint NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (plant,sku),
  CHECK ((plant='' AND sku='' AND state IN ('running','ready','failed')) OR
    (plant IN ('3001','6001','7001','8001','9001','5001','S101') AND sku ~ '^[A-Z0-9_-]{1,40}$' AND state IN ('checking','confirmed','unknown'))),
  CHECK (state <> 'confirmed' OR (code IS NOT NULL AND (NOT owned OR code='04')))
);
CREATE INDEX IF NOT EXISTS sap_turnover_current ON data_service.sap_turnover_snapshot(batch_id, plant, sku);
