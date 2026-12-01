import { db } from './db';
import { setCustomHolidays, type CustomHoliday } from './markets';

/** Panelden eklenen özel piyasa günlerini yükler (admin, gateway ve worker açılışta ve değişiklikte çağırır). */
export async function loadCustomHolidays() {
  const rows = await db()<CustomHoliday[]>`select market, to_char(day, 'YYYY-MM-DD') as day, kind, close_time, name from market_holidays order by day`;
  setCustomHolidays(rows);
  return rows.length;
}
