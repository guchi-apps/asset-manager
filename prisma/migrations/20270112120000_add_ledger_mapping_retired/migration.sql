-- 口座名の対応に「旧口座」の指定を足す（Issue #2104）
ALTER TABLE `LedgerSourceAccountMapping` ADD COLUMN `retired` BOOLEAN NOT NULL DEFAULT false;
