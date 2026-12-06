/** Cálculo de dias úteis em datas ISO (AAAA-MM-DD), em UTC para não depender do fuso do servidor. */
export const parseDay = (s: string) => new Date(s + 'T00:00:00Z');
export const fmtDay = (d: Date) => d.toISOString().slice(0, 10);
export const addDays = (s: string, n: number) => { const d = parseDay(s); d.setUTCDate(d.getUTCDate() + n); return fmtDay(d); };
export const diffDays = (a: string, b: string) => Math.round((parseDay(b).getTime() - parseDay(a).getTime()) / 864e5);

export function workingDays(start: string, end: string, opts: { weekendDays: number[]; holidays: Set<string>; halfDayEnd?: boolean }): number {
  if (end < start) return 0;
  let n = 0, lastIsWorking = false;
  for (let d = start; d <= end; d = addDays(d, 1)) {
    const wd = parseDay(d).getUTCDay();
    lastIsWorking = !opts.weekendDays.includes(wd) && !opts.holidays.has(d);
    if (lastIsWorking) n++;
  }
  return opts.halfDayEnd && lastIsWorking ? n - 0.5 : n;
}
