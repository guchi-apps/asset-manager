-- 1通のメールの複数の支払明細を別々に取り込めるようにする（Issue #2178）。
-- 既存の行は lineKey が空文字になり、ほかの値は変えない。
-- 途中の状態が残らないよう、列の追加と一意キーの差し替えは1つの ALTER TABLE で行う。
ALTER TABLE `ExternalPaymentImport`
    ADD COLUMN `lineKey` VARCHAR(64) NOT NULL DEFAULT '',
    DROP INDEX `ExternalPaymentImport_userId_source_externalId_key`,
    ADD UNIQUE INDEX `ExternalPaymentImport_userId_source_externalId_lineKey_key`(`userId`, `source`, `externalId`, `lineKey`);
