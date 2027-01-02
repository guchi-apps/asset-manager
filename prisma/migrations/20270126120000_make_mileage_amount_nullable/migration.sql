-- pre-migrate: retry-safe
-- ETCマイレージの還元額だけを削除しても、同じ日のポイント数を残せるようにする（Issue #2245）。
ALTER TABLE `LedgerMileageSnapshot` MODIFY `amount` INTEGER NULL;
