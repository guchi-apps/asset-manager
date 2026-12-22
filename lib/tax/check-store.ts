// 年末の確認の記録の読み書き（サーバー専用）。where には必ず userId を入れる。
import { prisma } from "@/lib/prisma";
import {
  CHECK_TOPICS,
  parseUncovered,
  type CheckRecordProposal,
  type CheckTopic,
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
    }));
}

export async function addCheckItem(userId: string, year: number, record: CheckRecordProposal): Promise<void> {
  const count = await prisma.taxCheckItem.count({ where: { userId, year } });
  if (count >= MAX_ITEMS_PER_YEAR) throw new Error("Too many tax check items");
  await prisma.taxCheckItem.create({
    data: {
      userId,
      year,
      topic: record.topic,
      summary: record.summary,
      uncovered: record.uncovered.join(",") || null,
    },
  });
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
