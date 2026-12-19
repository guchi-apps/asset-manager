-- レシートの店の電話番号と登録番号（#2017）
ALTER TABLE `ReceiptImport`
    ADD COLUMN `storePhone` VARCHAR(20) NULL,
    ADD COLUMN `registrationNumber` VARCHAR(14) NULL;
