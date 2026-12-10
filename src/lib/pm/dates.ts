/**
 * A date-only value ("2026-12-16") as local midnight.
 *
 * `new Date("2026-12-16")` is UTC midnight, which every US time zone shows as the 15th —
 * so due dates on the board and milestones read a day early. Full timestamps pass through.
 */
export function dateOnly(s: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s.slice(0, 10) === s ? s : "");
  return m ? new Date(+m[1], +m[2] - 1, +m[3]) : new Date(s);
}
