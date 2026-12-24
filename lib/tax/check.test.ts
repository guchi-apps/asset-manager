import assert from "node:assert/strict";
import { test } from "node:test";

import {
  describeDonation,
  normalizeRecord,
  normalizeReply,
  normalizeSlip,
  recentTurns,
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
  earthquakeInsurance: null,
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
  assert.deepEqual(reply.records, [{ topic: "household", summary: "変更なし", uncovered: [], deduction: null }]);
  assert.deepEqual(reply.quickReplies, ["はい"]);
});

test("票の入力値以外の手入力を数える", () => {
  assert.deepEqual(remainingManualFields({ annualGrossIncome: 1, employmentIncome: 2 }), ["employmentIncome"]);
});

test("会話は直近だけを残し、AIの返事から始める", () => {
  const turns = Array.from({ length: 31 }, (_, i) => ({ role: i % 2 === 0 ? "assistant" : "user", content: String(i) }));
  const recent = recentTurns(turns);
  assert.equal(recent.length, 29);
  assert.equal(recent[0].content, "2");
  assert.equal(recent.at(-1)!.content, "30");
  assert.equal(recentTurns(turns.slice(0, 30)).length, 30);
});

test("追加する控除は種類と正の金額がそろったときだけ残し、金額がある控除は「反映されません」から外す", () => {
  const record = { topic: "other", summary: "医療費", uncovered: ["medical", "housingLoan"] };
  const withAmount = normalizeRecord({ ...record, deduction: { key: "medical", amount: 150000 } })!;
  assert.deepEqual(withAmount.deduction, { key: "medical", amount: 150000 });
  assert.deepEqual(withAmount.uncovered, ["housingLoan"]);
  assert.equal(normalizeRecord({ ...record, deduction: { key: "medical", amount: 0 } })!.deduction, null);
  assert.equal(normalizeRecord({ ...record, deduction: { key: "unknown", amount: 1 } })!.deduction, null);
});

test("アプリで管理しているふるさと納税の金額をAIの文脈へ入れる", () => {
  const text = describeDonation(2026, { donated: 35000, total: 30000, donationCount: 2, municipalityCount: 1 });
  assert.match(text, /寄付済額: 35,000円/);
  assert.match(text, /2件・1自治体・合計30,000円/);
  assert.match(describeDonation(2026, { donated: 0, total: 0, donationCount: 0, municipalityCount: 0 }), /登録なし/);
});
