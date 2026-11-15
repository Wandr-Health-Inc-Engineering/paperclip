// Times as the team reads them, in the setup's time zone: "Nov 11, 2:00 am".

function format(at: Date, options: Intl.DateTimeFormatOptions, timeZone?: string): string {
  const words = (zone?: string) => new Intl.DateTimeFormat("en-US", { ...options, timeZone: zone }).format(at);
  try {
    return words(timeZone);
  } catch {
    // A time zone the runtime doesn't know: the server's own.
    return words();
  }
}

const lowerMeridiem = (text: string) => text.replace(/\s?(AM|PM)$/, (m) => ` ${m.trim().toLowerCase()}`);

/** "Nov 11, 2:00 am". */
export function shortWhen(at: Date, timeZone?: string): string {
  return lowerMeridiem(format(at, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", hour12: true }, timeZone));
}

/** "2:47 pm". */
export function clockWords(at: Date, timeZone?: string): string {
  return lowerMeridiem(format(at, { hour: "numeric", minute: "2-digit", hour12: true }, timeZone));
}

/** "Nov 10". */
export function shortDay(at: Date, timeZone?: string): string {
  return format(at, { month: "short", day: "numeric" }, timeZone);
}

/** "Nov 10", or "Nov 10, 2025" when it isn't this year: a day in text the model and the team read (notes, targets, audits). */
export function dayWords(at: Date, timeZone?: string, now: Date = new Date()): string {
  const year = (d: Date) => format(d, { year: "numeric" }, timeZone);
  return year(at) === year(now) ? shortDay(at, timeZone) : format(at, { month: "short", day: "numeric", year: "numeric" }, timeZone);
}
