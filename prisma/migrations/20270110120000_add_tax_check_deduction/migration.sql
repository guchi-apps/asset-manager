-- 年末の確認で追加する控除の種類と年間の支払額（#2043）
ALTER TABLE `TaxCheckItem` ADD COLUMN `deductionKey` VARCHAR(32) NULL,
    ADD COLUMN `amount` INTEGER NULL;
