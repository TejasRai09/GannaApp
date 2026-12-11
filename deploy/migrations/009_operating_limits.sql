SET @ddl = IF(EXISTS (
  SELECT 1 FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='org_settings' AND COLUMN_NAME='max_daily_indent'
), 'SELECT 1', 'ALTER TABLE org_settings ADD COLUMN max_daily_indent DECIMAL(14,2) NOT NULL DEFAULT 0');
PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @ddl = IF(EXISTS (
  SELECT 1 FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='org_settings' AND COLUMN_NAME='max_gate_indent'
), 'SELECT 1', 'ALTER TABLE org_settings ADD COLUMN max_gate_indent DECIMAL(14,2) NOT NULL DEFAULT 0');
PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @ddl = IF(EXISTS (
  SELECT 1 FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='org_settings' AND COLUMN_NAME='max_centre_indent'
), 'SELECT 1', 'ALTER TABLE org_settings ADD COLUMN max_centre_indent DECIMAL(14,2) NOT NULL DEFAULT 0');
PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

SET @ddl = IF(EXISTS (
  SELECT 1 FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='org_settings' AND COLUMN_NAME='max_yard_stock'
), 'SELECT 1', 'ALTER TABLE org_settings ADD COLUMN max_yard_stock DECIMAL(14,2) NOT NULL DEFAULT 0');
PREPARE stmt FROM @ddl;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
