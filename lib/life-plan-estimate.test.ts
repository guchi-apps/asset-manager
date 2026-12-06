import { strict as assert } from "node:assert"
import { describe, it } from "node:test"

import {
    buildChildEstimateMessage,
    buildChildEstimateSchema,
    estimatedStages,
    LifePlanEstimateError,
    parseChildEstimate,
    parseLivingEstimate,
    type EstimateHousehold,
} from "@/lib/life-plan-estimate"

const courses = { preschool: "public", elementary: "private", juniorHigh: "public", high: "public", university: "none" } as const
const household: EstimateHousehold = {
    currentYear: 2026,
    region: "東京23区",
    note: "",
    childBirthYears: [2028],
    ledger: {
        annualIncome: 6_000_000,
        annualExpense: 3_000_000,
        expenseByCategory: [{ id: 1, name: "住まい", amount: 1_200_000 }],
        housingCategoryIds: [1],
        months: 12,
    },
}
const response = (body: unknown) => ({ text: JSON.stringify(body), refused: false })

describe("life plan estimate", () => {
    it("skips the university stage when the child will not attend", () => {
        const stages = estimatedStages(courses)
        assert.ok(!stages.includes("university"))
        const schema = buildChildEstimateSchema(stages) as { properties: { stages: { required: string[] } } }
        assert.deepEqual(schema.properties.stages.required, stages)
    })

    it("describes the household with region, courses and category totals", () => {
        const text = buildChildEstimateMessage({ birthYear: 2026, courses }, household)
        assert.match(text, /東京23区/)
        assert.match(text, /小学校（6〜11歳）・私立/)
        assert.match(text, /住まい（住居費）: 120万円/)
        assert.match(text, /2028年生まれ予定/)
    })

    it("converts amounts to yen and drops unusable ones", () => {
        const result = parseChildEstimate(
            response({ basis: "b", stages: { infant: { amountManYen: 72.4, reason: "r" }, preschool: { amountManYen: 900_000, reason: "桁違い" } } }),
            ["infant", "preschool"]
        )
        assert.deepEqual(result.amounts, { infant: 720_000 })
        assert.deepEqual(result.reasons, { infant: "r" })
    })

    it("fails when no amount is usable or the model refuses", () => {
        assert.throws(() => parseChildEstimate(response({ stages: {} }), ["infant"]), LifePlanEstimateError)
        assert.throws(() => parseLivingEstimate(response({ amountManYen: -1 })), LifePlanEstimateError)
        assert.throws(() => parseLivingEstimate({ text: "", refused: true }), LifePlanEstimateError)
        assert.equal(parseLivingEstimate(response({ amountManYen: 240, basis: "b" })).amount, 2_400_000)
    })
})
