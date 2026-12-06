-- カード特典の年度の起点日（Issue #1794。ANA JCBカードは12月16日起点）。既存の口座は月初（1日）のまま。
-- AlterTable
ALTER TABLE `LedgerAccount` ADD COLUMN `rewardStartDay` INTEGER NOT NULL DEFAULT 1;
