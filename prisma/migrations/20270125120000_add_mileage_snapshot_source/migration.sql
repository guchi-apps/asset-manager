-- ETCマイレージの還元額・ポイント数をMEから取り込む（Issue #2230）。既存の行は手入力。
ALTER TABLE `LedgerMileageSnapshot`
    ADD COLUMN `points` INTEGER NULL,
    ADD COLUMN `source` VARCHAR(16) NOT NULL DEFAULT 'manual';
