-- 支出の見直し: 比べる世帯の区分と、カテゴリの対応費目（#2028）
ALTER TABLE `User`
    ADD COLUMN `householdProfile` VARCHAR(16) NULL;

ALTER TABLE `LedgerCategory`
    ADD COLUMN `statGroup` VARCHAR(16) NULL;
