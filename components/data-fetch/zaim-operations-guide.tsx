/**
 * Zaim連携の「こんなときは」（#1724）。
 *
 * Zaimで口座を連携した・削除した、証券口座で銘柄を買った・売ったときに、このアプリで何をすれば
 * よいかが整理されていなかった。画面のどこを触るかをその場で読めるよう、手順を短く並べる。
 * 詳細と理由は `docs/zaim-operations.md`。文言を変えたらそちらも揃える。
 */
const STEPS: { title: string; steps: string[] }[] = [
    {
        title: "Zaimに口座を連携した",
        steps: [
            "翌朝以降、「最新のZaim自動取得の明細」の「対応付かなかった」にZaimの名称が出ます",
            "銀行・カードなどは「取得元のデータ」タブの「残高から資産を登録」でまとめて登録できます（家計簿の口座で管理しているものは不要）",
            "証券の銘柄は「銘柄から資産を登録」でまとめて登録できます。証券口座の合計を資産にしている口座の銘柄は、二重に数えるため登録できません",
        ],
    },
    {
        title: "Zaimで口座を削除・非表示にした",
        steps: [
            "次の晩から「反映されなかった」に「Zaimに見当たらない」として出ます",
            "資産として残すなら「0円で記録して自動取得から外す」、名前が変わっただけなら「Zaim対応付け設定」で表示名を直します",
        ],
    },
    {
        title: "証券口座で新しい銘柄を買った",
        steps: [
            "翌日「対応付かなかった」に出たら、「銘柄から資産を登録」で選んで登録します（Zaim表示名「口座名/銘柄名」も設定されます）",
            "登録した資産の詳細で「入金・投資」を記録します（取得原価になります）",
            "以前「自動取得から外す」をした銘柄を買い直したときは、「Zaim対応付け設定」で自動取得の対象に戻します",
        ],
    },
    {
        title: "銘柄を全額売った",
        steps: [
            "先に資産詳細で「売却・出金」を記録します。評価額を先に0円にすると、元本と実現損益を自動計算できません",
            "そのあと「Zaimに見当たらない」の項目で「0円で記録して自動取得から外す」を押します",
            "同じ銘柄を旧NISA・新NISAなどで分けていた場合は「対応付けの確認が必要」になります。「Zaim対応付け設定」で残っている方だけに表示名を付け直します",
        ],
    },
    {
        title: "値が大きく動いて「直近から大きく乖離」になった",
        steps: [
            "売却・入出金で本当に変わったなら、売却を記録してから「この値で記録する」を押します。翌晩からはその値が基準になります。いまの記録が正しければ「今の記録のままにする」を押すと、値を変えずに警告から外れます",
            "心当たりが無ければ、対応付け先の名称が変わっていないかを「テスト読み込み」で確かめます",
        ],
    },
]

export function ZaimOperationsGuide() {
    return (
        <div className="flex flex-col divide-y rounded-lg border">
            {STEPS.map((item) => (
                <details key={item.title} className="group px-4 py-2.5">
                    <summary className="cursor-pointer text-sm font-medium marker:text-muted-foreground">
                        {item.title}
                    </summary>
                    <ol className="mt-2 list-decimal space-y-1 pl-5 text-xs text-muted-foreground">
                        {item.steps.map((step) => (
                            <li key={step}>{step}</li>
                        ))}
                    </ol>
                </details>
            ))}
        </div>
    )
}
