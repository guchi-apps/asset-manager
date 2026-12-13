-- Zaimとの対応を外した時点で、Zaimの残高に含まれていた手入力のポイント数（#1977）
ALTER TABLE `LedgerPointEarning` ADD COLUMN `zaimCountedPoints` INTEGER NOT NULL DEFAULT 0;

-- すでに対応を外した口座は、外す前に入れた行を「含まれている」にする
UPDATE `LedgerPointEarning` e
    INNER JOIN `LedgerAccount` a ON a.`id` = e.`accountId` AND a.`userId` = e.`userId`
SET e.`zaimCountedPoints` = e.`points`
WHERE a.`pointZaimUnlinkedAt` IS NOT NULL AND e.`createdAt` <= a.`pointZaimUnlinkedAt`;
