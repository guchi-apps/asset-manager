/**
 * レシートの店の電話番号と、適格請求書の登録番号の整形・検査（#2017）。
 * AIの読み取り値・画面の入力・サーバーの保存で同じ規則を使う。
 */

/** NFKCで全角英数字と記号を半角にそろえる。ダッシュ類と長音記号はNFKCで変わらないので `-` へ寄せる */
function toHalfWidth(value: string): string {
    return value.normalize("NFKC").replace(/[‐‑‒–—―−ー]/g, "-")
}

/** 国内の電話番号（0始まりの10〜11桁）にそろえる。区切りはハイフン。形式に合わなければ null */
export function normalizeStorePhone(value: unknown): string | null {
    if (typeof value !== "string") return null
    const phone = toHalfWidth(value)
        .trim()
        .replace(/^(TEL|電話番号|電話)\s*[:.]?/i, "")
        .replace(/[\s().]+/g, "-")
        .replace(/-+/g, "-")
        .replace(/^-|-$/g, "")
    if (!/^0[\d-]+$/.test(phone)) return null
    const digits = phone.replace(/-/g, "").length
    return digits === 10 || digits === 11 ? phone : null
}

/** 登録番号（T＋13桁）にそろえる。形式に合わなければ null。実在は確かめない */
export function normalizeRegistrationNumber(value: unknown): string | null {
    if (typeof value !== "string") return null
    const number = toHalfWidth(value)
        .replace(/[\s-]/g, "")
        .replace(/^登録番号:?/, "")
        .toUpperCase()
    return /^T\d{13}$/.test(number) ? number : null
}

/** 手入力の検査。空欄は正しい入力（消す）。合わなければ画面に出す文言を返す */
export function storePhoneError(value: string): string | null {
    if (value.trim() === "" || normalizeStorePhone(value) !== null) return null
    return "電話番号は0から始まる10〜11桁で入力してください"
}

export function registrationNumberError(value: string): string | null {
    if (value.trim() === "" || normalizeRegistrationNumber(value) !== null) return null
    return "登録番号は「T」と13桁の数字で入力してください"
}

export interface StoreContactInput {
    /** 送らなければ保存済みの値を残す。空欄・null は消す */
    storePhone?: string | null
    registrationNumber?: string | null
}

/** 保存する値に直す。形式に合わない入力は黙って消さずに投げる */
export function toStoreContactData(input: StoreContactInput): StoreContactInput {
    const data: StoreContactInput = {}
    if (input.storePhone !== undefined) {
        const error = storePhoneError(input.storePhone ?? "")
        if (error) throw new Error(error)
        data.storePhone = normalizeStorePhone(input.storePhone)
    }
    if (input.registrationNumber !== undefined) {
        const error = registrationNumberError(input.registrationNumber ?? "")
        if (error) throw new Error(error)
        data.registrationNumber = normalizeRegistrationNumber(input.registrationNumber)
    }
    return data
}
