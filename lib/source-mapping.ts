import { MF_PROVIDER, ZAIM_PROVIDER } from "@/lib/ledger-sources/mapping"
import { splitAliases, toMatchKey, type ValuationSourceKey } from "@/lib/zaim-match"

export const ledgerProvider = (source: ValuationSourceKey) => source === "ZAIM" ? ZAIM_PROVIDER : MF_PROVIDER
export const valuationSource = (provider: string): ValuationSourceKey => provider === MF_PROVIDER ? "MONEYFORWARD" : "ZAIM"
export const aliasField = (source: ValuationSourceKey) => source === "ZAIM" ? "valuationAlias" : "moneyForwardAlias"
export const aliasParts = (value: string | null) => (value ?? "").split(/[,、|]/).map((part) => part.trim()).filter(Boolean)

export function itemKey(source: ValuationSourceKey, name: string): string {
    return `${source}:${toMatchKey(source === "MONEYFORWARD" ? name.replaceAll("／", "/") : name)}`
}

export interface SourceAsset {
    id: number
    name: string
    valuationSource: ValuationSourceKey
    valuationAlias: string | null
    moneyForwardAlias: string | null
    isValuationTarget: boolean
}

export function activeItemKeys(asset: SourceAsset): string[] {
    return asset.isValuationTarget
        ? splitAliases(asset[aliasField(asset.valuationSource)]).map((name) => itemKey(asset.valuationSource, name))
        : []
}

/** 銘柄の合計と個別行は重なる。異なる行番号どうしは独立する。 */
export function overlapsSourceItem(left: string, right: string): boolean {
    const rowBase = (key: string) => key.match(/^(.+\/.+)#\d+$/)?.[1]
    return left === right || rowBase(left) === right || rowBase(right) === left
}
