-- pre-migrate: retry-safe
-- 見送ったZaim取得の項目を、データ連携画面から記録・後始末できるようにする（#1724）。
-- 対象のカテゴリと、片付けた時刻を持つ。どちらも既存の行は NULL のまま。
-- ADD COLUMN IF NOT EXISTS は MySQL 8.0 に無いので、列が無いときだけ PREPARE で追加する（何度流しても同じ結果になる）。
SET @data_fetch_item_category_ddl = IF(
    (SELECT COUNT(*) FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'DataFetchItem' AND COLUMN_NAME = 'categoryId') = 0,
    'ALTER TABLE `DataFetchItem` ADD COLUMN `categoryId` INTEGER NULL',
    'SELECT 1'
);
PREPARE data_fetch_item_category_stmt FROM @data_fetch_item_category_ddl;
EXECUTE data_fetch_item_category_stmt;
DEALLOCATE PREPARE data_fetch_item_category_stmt;

SET @data_fetch_item_resolved_ddl = IF(
    (SELECT COUNT(*) FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'DataFetchItem' AND COLUMN_NAME = 'resolvedAt') = 0,
    'ALTER TABLE `DataFetchItem` ADD COLUMN `resolvedAt` DATETIME(3) NULL',
    'SELECT 1'
);
PREPARE data_fetch_item_resolved_stmt FROM @data_fetch_item_resolved_ddl;
EXECUTE data_fetch_item_resolved_stmt;
DEALLOCATE PREPARE data_fetch_item_resolved_stmt;
