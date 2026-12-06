-- ライフプラン（生涯収支計画。Issue #1758）。1ユーザー1行で、計画は data（JSON）に持つ。
-- relationMode = "prisma" のため外部キーは張らない。
-- CreateTable
CREATE TABLE `LifePlan` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `userId` VARCHAR(191) NOT NULL,
    `data` JSON NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `LifePlan_userId_key`(`userId`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
