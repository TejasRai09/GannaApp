-- Archive the exact decision-time inputs with each new run, compressed and
-- fetched only on request. Existing runs have no archive.
SET @add_decision_snapshot = IF(
    EXISTS (SELECT 1 FROM information_schema.COLUMNS
             WHERE TABLE_SCHEMA = DATABASE()
               AND TABLE_NAME = 'calculation_runs'
               AND COLUMN_NAME = 'decision_snapshot'),
    'SELECT 1',
    'ALTER TABLE calculation_runs ADD COLUMN decision_snapshot LONGBLOB NULL'
);
PREPARE add_decision_snapshot FROM @add_decision_snapshot;
EXECUTE add_decision_snapshot;
DEALLOCATE PREPARE add_decision_snapshot;
