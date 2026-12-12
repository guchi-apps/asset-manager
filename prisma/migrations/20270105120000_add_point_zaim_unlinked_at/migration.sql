-- Zaimの口座との対応付けを外した時刻（#1977）。手入力のポイントの二重計上を防ぐ
ALTER TABLE `LedgerAccount` ADD COLUMN `pointZaimUnlinkedAt` DATETIME(3) NULL;
