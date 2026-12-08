-- ---------------------------------------------------------------------------
-- Keep the old app's record and the improved app's results side by side.
--
-- From 8 December 2026 the app reads arrival rates from the latest orders
-- (the "nowcast") when the indent is the plant team's Daily Indent Pad. The
-- scorecard needs to tell those predictions apart from the earlier method's,
-- so each prediction records its method.
--
-- rerun_ledger holds the improved method re-run on days before it went live,
-- on the files as they stood each morning. It is a separate table so the
-- record of what the app actually said is never overwritten.
-- ---------------------------------------------------------------------------

DROP PROCEDURE IF EXISTS add_col_if_missing;

DELIMITER //
CREATE PROCEDURE add_col_if_missing(
  IN tbl VARCHAR(64), IN col VARCHAR(64), IN def VARCHAR(512)
)
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = tbl AND COLUMN_NAME = col
  ) THEN
    SET @ddl = CONCAT('ALTER TABLE `', tbl, '` ADD COLUMN `', col, '` ', def);
    PREPARE s FROM @ddl; EXECUTE s; DEALLOCATE PREPARE s;
  END IF;
END //
DELIMITER ;

CALL add_col_if_missing('indent_ledger', 'method',
  'VARCHAR(16) DEFAULT NULL COMMENT ''model or nowcast: how the app estimated arrival rates''');

DROP PROCEDURE add_col_if_missing;

CREATE TABLE IF NOT EXISTS rerun_ledger (
  id             INT AUTO_INCREMENT PRIMARY KEY,
  org_id         INT          NOT NULL,
  method         VARCHAR(16)  NOT NULL DEFAULT 'nowcast',
  delivery_date  DATE         NOT NULL,
  centre_id      VARCHAR(32)  NOT NULL,
  centre_name    VARCHAR(255) DEFAULT NULL,
  is_gate        TINYINT(1)   NOT NULL DEFAULT 0,
  requirement    DECIMAL(14,2) DEFAULT NULL,
  app_indent     DECIMAL(14,2) DEFAULT NULL,
  actual_indent  DECIMAL(14,2) DEFAULT NULL COMMENT 'plant team decided indent',
  actual_arrival DECIMAL(14,2) DEFAULT NULL,
  note           VARCHAR(255) DEFAULT NULL,
  created_at     TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_rerun (org_id, method, delivery_date, centre_id),
  KEY idx_rerun_day (org_id, delivery_date)
);
