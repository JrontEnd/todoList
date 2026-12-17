const DAY = 86_400_000;

/** 解析 YYYY-MM-DD 为本地时间中午，避开夏令时边界。 */
export function parseDate(iso: string): Date {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d, 12);
}

export function toISO(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function todayISO(): string {
  return toISO(new Date());
}

export function addDays(iso: string, days: number): string {
  const date = parseDate(iso);
  date.setDate(date.getDate() + days);
  return toISO(date);
}

/** b 与 a 相差的天数（b - a）。 */
export function diffDays(a: string, b: string): number {
  return Math.round((parseDate(b).getTime() - parseDate(a).getTime()) / DAY);
}

/** 所在周的周一。 */
export function startOfWeek(iso: string): string {
  const weekday = (parseDate(iso).getDay() + 6) % 7;
  return addDays(iso, -weekday);
}

/** 形如 12/14 的短日期。 */
export function formatMD(iso: string): string {
  const date = parseDate(iso);
  return `${date.getMonth() + 1}/${date.getDate()}`;
}

export function minISO(values: string[]): string {
  return values.reduce((a, b) => (b < a ? b : a));
}

export function maxISO(values: string[]): string {
  return values.reduce((a, b) => (b > a ? b : a));
}
