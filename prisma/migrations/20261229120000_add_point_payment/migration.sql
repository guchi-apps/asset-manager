-- pre-migrate: retry-safe
-- アプリ外のポイント・クーポンで払った分を持てるようにする（#1692）。
-- ADD COLUMN IF NOT EXISTS は MySQL 8.0 に無いので、列が無いときだけ PREPARE で追加する（何度流しても同じ結果になる）。
SET @ledger_line_point_ddl = IF(
    (SELECT COUNT(*) FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'LedgerLine' AND COLUMN_NAME = 'pointPayment') = 0,
    'ALTER TABLE `LedgerLine` ADD COLUMN `pointPayment` BOOLEAN NOT NULL DEFAULT false',
    'SELECT 1'
);
PREPARE ledger_line_point_stmt FROM @ledger_line_point_ddl;
EXECUTE ledger_line_point_stmt;
DEALLOCATE PREPARE ledger_line_point_stmt;

SET @receipt_point_ddl = IF(
    (SELECT COUNT(*) FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'ReceiptImport' AND COLUMN_NAME = 'pointPaymentAmount') = 0,
    'ALTER TABLE `ReceiptImport` ADD COLUMN `pointPaymentAmount` INTEGER NULL',
    'SELECT 1'
);
PREPARE receipt_point_stmt FROM @receipt_point_ddl;
EXECUTE receipt_point_stmt;
DEALLOCATE PREPARE receipt_point_stmt;
