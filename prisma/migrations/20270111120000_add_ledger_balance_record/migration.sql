-- 口座の「その日の終わりの残高」の記録（#2077）
CREATE TABLE `LedgerBalanceRecord` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `userId` VARCHAR(191) NOT NULL,
    `accountId` INTEGER NOT NULL,
    `date` VARCHAR(10) NOT NULL,
    `balance` INTEGER NOT NULL,
    `source` ENUM('MANUAL', 'IMAGE', 'CSV') NOT NULL DEFAULT 'MANUAL',
    `zaimAmount` INTEGER NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `LedgerBalanceRecord_userId_accountId_idx`(`userId`, `accountId`),
    UNIQUE INDEX `LedgerBalanceRecord_accountId_date_key`(`accountId`, `date`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
