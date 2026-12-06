-- カード特典の「達成でもらえる特典」の内容（Issue #1783。例: 10,000ポイント・5,000マイル）。
-- AlterTable
ALTER TABLE `LedgerAccount` ADD COLUMN `rewardBenefit` VARCHAR(30) NULL;
