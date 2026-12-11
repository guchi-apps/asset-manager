-- ふるさと納税の寄付登録APIの冪等キー（#1897）。
-- 途中だけ適用された状態を作らないよう、カラムと一意制約を1文で足す。
ALTER TABLE `FurusatoDonation`
    ADD COLUMN `sourceKey` VARCHAR(191) NULL,
    ADD UNIQUE INDEX `FurusatoDonation_userId_sourceKey_key`(`userId`, `sourceKey`);
