-- 取得元（Zaim・ME）から最後に取れた口座の残高を保存する（Issue #2194）。
CREATE TABLE `LedgerFetchedBalance` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `userId` VARCHAR(191) NOT NULL,
    `accountId` INTEGER NOT NULL,
    `provider` VARCHAR(16) NOT NULL,
    `sourceName` VARCHAR(191) NOT NULL,
    `amount` INTEGER NOT NULL,
    `sourceUpdatedAt` DATETIME(3) NULL,
    `fetchedAt` DATETIME(3) NOT NULL,
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `LedgerFetchedBalance_accountId_key`(`accountId`),
    INDEX `LedgerFetchedBalance_userId_idx`(`userId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
