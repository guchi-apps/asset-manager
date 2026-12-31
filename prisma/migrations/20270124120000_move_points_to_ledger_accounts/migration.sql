-- ポイントの口座の単位（#2195）。NULL は pt なので、既存の口座の見え方は変わらない
ALTER TABLE `LedgerAccount` ADD COLUMN `pointUnit` VARCHAR(8) NULL;

-- Zaimのポイントを移した先の口座（#2195）。NULL は未移行
ALTER TABLE `LedgerPointSetting` ADD COLUMN `accountId` INTEGER NULL;

-- 明細を「取らない」にしたポイントの口座は、Zaimの対応が残っていても手入力のポイントを残高に足すようになる。
-- いまの残高に含まれているぶんを二重に数えないよう、今あるポイントを基準値として控える
UPDATE `LedgerPointEarning` e
INNER JOIN `LedgerAccount` a ON a.`id` = e.`accountId`
SET e.`zaimCountedPoints` = e.`points`
WHERE a.`kind` = 'POINT' AND a.`importProvider` = 'none'
  AND EXISTS (SELECT 1 FROM `LedgerSourceAccountMapping` m WHERE m.`userId` = a.`userId` AND m.`accountId` = a.`id` AND m.`provider` = 'zaim' AND m.`target` = 'ACCOUNT');

UPDATE `LedgerAccount` a
SET a.`pointZaimUnlinkedAt` = CURRENT_TIMESTAMP(3)
WHERE a.`kind` = 'POINT' AND a.`importProvider` = 'none'
  AND EXISTS (SELECT 1 FROM `LedgerSourceAccountMapping` m WHERE m.`userId` = a.`userId` AND m.`accountId` = a.`id` AND m.`provider` = 'zaim' AND m.`target` = 'ACCOUNT');
