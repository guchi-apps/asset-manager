"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

const OTHER_YEAR = "other";

/** 対象年の切替。記録の無い年は「別の年を開く」から年を入力して開く */
export function TaxYearPicker({
  years,
  selectedYear,
  lockedYears,
}: {
  years: number[];
  selectedYear: number;
  lockedYears: number[];
}) {
  const router = useRouter();
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [year, setYear] = useState(() => String(selectedYear - 1));

  function handleOpenYear() {
    const parsed = Number(year);
    if (!Number.isInteger(parsed) || parsed < 2000 || parsed > 2100) {
      toast.error("2000〜2100の年を入力してください");
      return;
    }
    setIsDialogOpen(false);
    router.push(`/tax?year=${parsed}`);
  }

  return (
    <>
      <Select
        value={String(selectedYear)}
        onValueChange={(value) => {
          if (value === OTHER_YEAR) setIsDialogOpen(true);
          else router.push(`/tax?year=${value}`);
        }}
      >
        <SelectTrigger aria-label="対象年" className="min-w-28">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {years.map((y) => (
            <SelectItem key={y} value={String(y)}>
              {y}年{lockedYears.includes(y) && "（確定）"}
            </SelectItem>
          ))}
          <SelectSeparator />
          <SelectItem value={OTHER_YEAR}>別の年を開く…</SelectItem>
        </SelectContent>
      </Select>

      <Dialog open={isDialogOpen} onOpenChange={setIsDialogOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>別の年を開く</DialogTitle>
            <DialogDescription>記録の無い年も開けます。</DialogDescription>
          </DialogHeader>
          <form
            className="min-w-0 space-y-4"
            onSubmit={(e) => {
              e.preventDefault();
              handleOpenYear();
            }}
          >
            <div className="space-y-1.5">
              <Label htmlFor="tax-year-other">年</Label>
              <Input
                id="tax-year-other"
                type="number"
                min={2000}
                max={2100}
                value={year}
                onChange={(e) => setYear(e.target.value)}
              />
            </div>
            <DialogFooter>
              <Button type="submit">開く</Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}
