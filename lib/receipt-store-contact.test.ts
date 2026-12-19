import assert from "node:assert/strict"
import { describe, it } from "node:test"

import { normalizeRegistrationNumber, normalizeStorePhone, toStoreContactData } from "./receipt-store-contact"

describe("normalizeStorePhone", () => {
    it("全角と区切りの揺れをハイフンにそろえる", () => {
        assert.equal(normalizeStorePhone("TEL：０３（０００0）００００"), "03-0000-0000")
        assert.equal(normalizeStorePhone("0120ー000−000"), "0120-000-000")
        assert.equal(normalizeStorePhone("09000000000"), "09000000000")
    })

    it("桁数や先頭が合わなければ null", () => {
        assert.equal(normalizeStorePhone("03-0000-000"), null)
        assert.equal(normalizeStorePhone("1234567890"), null)
        assert.equal(normalizeStorePhone(null), null)
    })
})

describe("normalizeRegistrationNumber", () => {
    it("全角・空白・ハイフンをそろえる", () => {
        assert.equal(normalizeRegistrationNumber("登録番号：ｔ１２３４-５６７８-９０１２３"), "T1234567890123")
    })

    it("T＋13桁でなければ null", () => {
        assert.equal(normalizeRegistrationNumber("T123456789012"), null)
        assert.equal(normalizeRegistrationNumber("1234567890123"), null)
    })
})

describe("toStoreContactData", () => {
    it("送らない項目は含めず、空欄は null にする", () => {
        assert.deepEqual(toStoreContactData({}), {})
        assert.deepEqual(toStoreContactData({ storePhone: " " }), { storePhone: null })
    })

    it("形式に合わない入力は投げる", () => {
        assert.throws(() => toStoreContactData({ registrationNumber: "T1" }), /13桁/)
    })
})
