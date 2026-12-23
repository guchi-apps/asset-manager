// 年末の確認の記録の読み書き（サーバー専用）。where には必ず userId を入れる。
import { prisma } from "@/lib/prisma";
import {
  CHECK_TOPICS,
  parseUncovered,
  supersededSummary,
  type CheckRecordProposal,
  type CheckTopic,
  parseDeduction,
  type TaxCheckItemView,
  type UncoveredKey,
} from "./check";

const MAX_ITEMS_PER_YEAR = 50;

export async function getCheckItems(userId: string, year: number): Promise<TaxCheckItemView[]> {
  const rows = await prisma.taxCheckItem.findMany({
    where: { userId, year },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    take: MAX_ITEMS_PER_YEAR,
  });
  return rows
    .filter((row) => (CHECK_TOPICS as readonly string[]).includes(row.topic))
    .map((row) => ({
      id: row.id,
      topic: row.topic as CheckTopic,
      summary: row.summary,
      uncovered: parseUncovered(row.uncovered),
      deduction: parseDeduction({ key: row.deductionKey, amount: row.amount }),
    }));
}

/**
 * 追加する控除は年・種類ごとに1件（年間の合計）。同じ種類を登録し直すと置き換える。
 * 古い行が計算に入らない控除の印も持つ場合は、行を消さずに金額だけを外して印を残し、
 * 要約には置き換え済みと付ける（要約文に旧金額が書かれていることがある）。
 */
export async function addCheckItem(userId: string, year: number, record: CheckRecordProposal): Promise<void> {
  const { deduction } = record;
  const replaced = deduction ? { userId, year, deductionKey: deduction.key } : null;
  const count =
    (await prisma.taxCheckItem.count({ where: { userId, year } })) -
    (replaced ? await prisma.taxCheckItem.count({ where: { ...replaced, uncovered: null } }) : 0);
  if (count >= MAX_ITEMS_PER_YEAR) throw new Error("Too many tax check items");
  const create = prisma.taxCheckItem.create({
    data: {
      userId,
      year,
      topic: record.topic,
      summary: record.summary,
      uncovered: record.uncovered.join(",") || null,
      deductionKey: deduction?.key ?? null,
      amount: deduction?.amount ?? null,
    },
  });
  if (replaced) {
    const kept = await prisma.taxCheckItem.findMany({
      where: { ...replaced, uncovered: { not: null } },
      select: { id: true, summary: true },
    });
    await prisma.$transaction([
      prisma.taxCheckItem.deleteMany({ where: { ...replaced, uncovered: null } }),
      ...kept.map((row) =>
        prisma.taxCheckItem.update({ where: { id: row.id }, data: { summary: supersededSummary(row.summary) } })
      ),
      prisma.taxCheckItem.updateMany({ where: replaced, data: { deductionKey: null, amount: null } }),
      create,
    ]);
  } else {
    await create;
  }
}

/** 源泉徴収票の記録は1年に1件。読み込み直したら置き換える */
export async function replaceWithholdingItem(
  userId: string,
  year: number,
  summary: string,
  uncovered: UncoveredKey[]
): Promise<void> {
  await prisma.$transaction([
    prisma.taxCheckItem.deleteMany({ where: { userId, year, topic: "withholding" } }),
    prisma.taxCheckItem.create({
      data: { userId, year, topic: "withholding", summary, uncovered: uncovered.join(",") || null },
    }),
  ]);
}

export async function deleteCheckItem(userId: string, id: string): Promise<void> {
  await prisma.taxCheckItem.deleteMany({ where: { id, userId } });
}
