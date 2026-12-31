-- 口座ごとの残高の取得元（#2193）。NULL は明細の取得元に合わせるので、既存の口座の動きは変わらない
ALTER TABLE `LedgerAccount` ADD COLUMN `balanceProvider` VARCHAR(32) NULL;
