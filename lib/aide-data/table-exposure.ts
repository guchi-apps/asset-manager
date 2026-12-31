/**
 * 全テーブルについて、目録（catalog.ts）へ出すか、出さないか（理由付き）の宣言（Issue #1968）。
 *
 * **`prisma/schema.prisma` に `model` を足したら、同じPRでここへ足す**（足さないと table-exposure.test.ts が落ちる）。
 * `expose` はそのテーブルの中身を集計して出している情報名。行や列をそのまま出すという意味ではない。
 * 契約は guchi-apps/aide の `docs/app-data-contract.md`「テーブルごとの公開可否の宣言」。
 */
import type { SourceName } from "@/lib/aide-data/catalog"

export type TableExposure = { expose: readonly SourceName[] } | { hidden: string }

const DETAIL = "個々の取引の明細は出さない（残高・取得原価の集計の材料にだけ使う）"
const RECEIPT = "レシート・メール・カード明細の取り込みと照合の記録"
const ZAIM = "Zaim連携の設定と取り込みの記録"
const RUN_LOG = "運用の記録"
const LEDGER_SETTING = "家計簿の分類・取り込みの設定"
const SUBSCRIPTION = "定期払いはAIDEの専用のAPIで扱う"
const PAYROLL = "給与・税は敏感な情報のため、この経路に出さない"

export const TABLE_EXPOSURE: Record<string, TableExposure> = {
    User: { hidden: "利用者のメール・プロフィール・認証の対応付け" },
    NativeAuthHandoff: { hidden: "認証の資格情報" },

    Category: {
        expose: ["assets", "investment_performance", "asset_history", "recurring_deposits", "allocation_targets", "accounts"],
    },
    Asset: { expose: ["assets", "investment_performance", "asset_history", "allocation_targets", "accounts"] },
    TagGroup: { expose: ["assets", "allocation_targets"] },
    TagOption: { expose: ["assets", "allocation_targets"] },
    CategoryTag: { expose: ["assets", "allocation_targets"] },
    AllocationTarget: { expose: ["allocation_targets"] },
    RecurringDeposit: { expose: ["recurring_deposits", "allocation_targets"] },
    RecurringDepositMonth: { expose: ["recurring_deposits"] },
    Index: { expose: ["indices"] },
    IndexValue: { expose: ["indices"] },
    LedgerAccount: { expose: ["accounts"] },

    Transaction: { hidden: DETAIL },
    LedgerEntry: { hidden: DETAIL },
    LedgerLine: { hidden: DETAIL },
    LedgerPayment: { hidden: DETAIL },
    LedgerPointEarning: { hidden: DETAIL },
    LedgerAdvance: { hidden: "立て替えの明細と相手の名前" },

    ReceiptImport: { hidden: RECEIPT },
    ReceiptItem: { hidden: RECEIPT },
    ProductClassificationRule: { hidden: RECEIPT },
    CardReconciliationDismissal: { hidden: RECEIPT },
    CardStorePairVerdict: { hidden: RECEIPT },
    ExternalPaymentImport: { hidden: RECEIPT },

    ZaimGenre: { hidden: ZAIM },
    ZaimAccount: { hidden: ZAIM },
    ZaimGenreSuggestion: { hidden: ZAIM },
    ZaimCopyRule: { hidden: ZAIM },
    ZaimCopiedEntry: { hidden: ZAIM },

    DataFetchRun: { hidden: RUN_LOG },
    DataFetchItem: { hidden: RUN_LOG },
    AiUsageLog: { hidden: RUN_LOG },
    LegacyImportRecord: { hidden: RUN_LOG },
    LedgerImportBatch: { hidden: RUN_LOG },

    LedgerCategory: { hidden: LEDGER_SETTING },
    LedgerSourceAccountMapping: { hidden: LEDGER_SETTING },
    LedgerSourceCategoryMapping: { hidden: LEDGER_SETTING },
    LedgerClassificationRule: { hidden: LEDGER_SETTING },
    LedgerSourceRecord: { hidden: ZAIM },
    LedgerPointOrder: { hidden: "画面の並び順の設定" },
    LedgerPointSetting: { hidden: "画面の表示名・色の設定" },
    LedgerCardWithdrawalConfirmation: { hidden: "カードの引き落としはAIDEの専用のAPIで扱う" },
    LedgerRewardSnapshot: { hidden: "カードの特典の利用額。資産の集計に含まれない" },
    LedgerBalanceRecord: { hidden: "口座の残高の記録。残高の計算の途中の値で、残高そのものは残高のAPIで返す" },
    LedgerFetchedBalance: { hidden: "取得元から最後に取れた残高の控え。取得元を読めないときの画面表示だけに使い、残高そのものは残高のAPIで返す" },
    LedgerMileageSnapshot: { hidden: "ETCマイレージの還元残高。資産の集計に含まれない" },
    CreditCard: { hidden: "カード番号の一部を持つ。AIDEの専用のAPIで扱う" },

    SubscriptionPaymentMethod: { hidden: SUBSCRIPTION },
    SubscriptionLabel: { hidden: SUBSCRIPTION },
    Subscription: { hidden: SUBSCRIPTION },
    SubscriptionSuggestionDismissal: { hidden: SUBSCRIPTION },
    SubscriptionPrice: { hidden: SUBSCRIPTION },
    SubscriptionPaymentMethodHistory: { hidden: SUBSCRIPTION },
    SubscriptionLabelLink: { hidden: SUBSCRIPTION },

    Salary: { hidden: PAYROLL },
    SalaryAgentImport: { hidden: PAYROLL },
    SalaryAgentApproval: { hidden: PAYROLL },
    Bonus: { hidden: PAYROLL },
    PayItem: { hidden: PAYROLL },
    TaxSetting: { hidden: PAYROLL },
    Deduction: { hidden: PAYROLL },
    TaxCalculationOverride: { hidden: PAYROLL },
    TaxCheckItem: { hidden: PAYROLL },
    FurusatoDonation: { hidden: "ふるさと納税はAIDEの専用のAPIで扱う" },
    LifePlan: { hidden: "生涯収支の前提は利用者のプロフィールに当たる" },
}
