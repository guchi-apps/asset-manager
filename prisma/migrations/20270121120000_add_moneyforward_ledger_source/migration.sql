-- AlterTable
ALTER TABLE `LedgerAccount` ADD COLUMN `importProvider` VARCHAR(32) NULL,
    ADD COLUMN `importSwitchDate` VARCHAR(10) NULL;

-- AlterTable
ALTER TABLE `LedgerSourceRecord` ADD COLUMN `duplicateOfEntryId` INTEGER NULL;

-- CreateIndex
CREATE INDEX `LedgerSourceRecord_duplicateOfEntryId_idx` ON `LedgerSourceRecord`(`duplicateOfEntryId`);

-- AlterTable
ALTER TABLE `DataFetchRun` MODIFY `job` ENUM('ZAIM_VALUATION', 'INDEX_VALUE', 'RECURRING_DEPOSIT', 'LEDGER_TRANSACTIONS', 'MF_VALUATION', 'MF_LEDGER_TRANSACTIONS') NOT NULL;
