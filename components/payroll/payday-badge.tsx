import { Badge } from "@/components/ui/badge"
import { isBeforePayday } from "@/lib/payroll/statement"
import { getCalendarDayKey } from "@/lib/valuation-day"

export function PaydayBadge({ salaryDate }: { salaryDate: string }) {
    return isBeforePayday(salaryDate, getCalendarDayKey(new Date())) ? <Badge>支給日前</Badge> : null
}
