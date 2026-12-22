import assert from "node:assert/strict";
import { test } from "node:test";

import {
  normalizeReply,
  normalizeSlip,
  remainingManualFields,
  slipReflection,
  slipYearError,
  uncoveredLabels,
} from "./check";

const slip = {
  year: 2026,
  paymentAmount: 4800000,
  socialInsurance: 700000,
  withheldTax: null,
  newLifeInsurance: 60000,
  careMedicalInsurance: null,
  newPensionInsurance: null,
  hasOldLifeInsurance: false,
  uncovered: [],
};

test("読めた項目だけを反映の対象にする", () => {
  assert.deepEqual(slipReflection(normalizeSlip(slip)!), {
    overrides: { annualGrossIncome: 4800000, socialInsuranceTotal: 700000 },
    deductions: { lifeInsuranceGeneral: 60000 },
  });
});

test("年分が違う・読めない票は反映できない", () => {
  assert.equal(slipYearError(normalizeSlip(slip)!, 2026), null);
  assert.match(slipYearError(normalizeSlip(slip)!, 2027)!, /2026年分/);
  assert.match(slipYearError(normalizeSlip({ ...slip, year: null })!, 2026)!, /読み取れない/);
});

test("旧制度の保険料があれば、計算に入らない控除として残す", () => {
  const result = normalizeSlip({ ...slip, hasOldLifeInsurance: true, uncovered: ["housingLoan", "unknown"] })!;
  assert.deepEqual(result.uncovered, ["housingLoan", "oldLifeInsurance"]);
  assert.deepEqual(uncoveredLabels([result, result]), ["住宅ローン控除", "旧制度の生命保険料控除"]);
});

test("負の値・小数は読めなかった扱いにする", () => {
  const result = normalizeSlip({ ...slip, paymentAmount: -1, socialInsurance: 1.5 })!;
  assert.equal(result.paymentAmount, null);
  assert.equal(result.socialInsurance, null);
});

test("AIの応答から、空の記録と壊れたJSONを除く", () => {
  assert.equal(normalizeReply("not json"), null);
  const reply = normalizeReply(
    JSON.stringify({
      reply: "確認します",
      withholding: null,
      records: [
        { topic: "household", summary: " 変更なし ", uncovered: [] },
        { topic: "withholding", summary: "対象外", uncovered: [] },
        { topic: "other", summary: "", uncovered: [] },
      ],
      quickReplies: ["はい", ""],
    })
  )!;
  assert.deepEqual(reply.records, [{ topic: "household", summary: "変更なし", uncovered: [] }]);
  assert.deepEqual(reply.quickReplies, ["はい"]);
});

test("票の入力値以外の手入力を数える", () => {
  assert.deepEqual(remainingManualFields({ annualGrossIncome: 1, employmentIncome: 2 }), ["employmentIncome"]);
});
