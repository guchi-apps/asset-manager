-- pre-migrate: retry-safe
-- レシート・メールの紐付けで金額と支払いを変えた取引の、変える前後を持てるようにする（#1699）。
-- ADD COLUMN IF NOT EXISTS は MySQL 8.0 に無いので、列が無いときだけ PREPARE で追加する（何度流しても同じ結果になる）。
SET @receipt_split_restore_ddl = IF(
    (SELECT COUNT(*) FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'LedgerEntry' AND COLUMN_NAME = 'receiptSplitRestore') = 0,
    'ALTER TABLE `LedgerEntry` ADD COLUMN `receiptSplitRestore` JSON NULL',
    'SELECT 1'
);
PREPARE receipt_split_restore_stmt FROM @receipt_split_restore_ddl;
EXECUTE receipt_split_restore_stmt;
DEALLOCATE PREPARE receipt_split_restore_stmt;
