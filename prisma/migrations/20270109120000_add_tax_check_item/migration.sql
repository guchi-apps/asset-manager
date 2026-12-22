-- 税務確認の年末の確認で登録した事項（#2035）
CREATE TABLE `TaxCheckItem` (
    `id` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `year` INTEGER NOT NULL,
    `topic` VARCHAR(16) NOT NULL,
    `summary` VARCHAR(255) NOT NULL,
    `uncovered` VARCHAR(191) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `TaxCheckItem_userId_year_idx`(`userId`, `year`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
