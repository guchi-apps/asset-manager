-- 取り込んだ時点の明細の記載（#2034）
ALTER TABLE `SalaryAgentImport` ADD COLUMN `statement` JSON NULL;
