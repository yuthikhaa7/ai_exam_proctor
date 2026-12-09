export const IST_TIMEZONE = "Asia/Kolkata";

/**
 * Parse a backend timestamp string or Date safely as UTC if no timezone offset is present.
 * FastAPI/SQLite may emit naive ISO timestamps (e.g. "2026-11-29T06:00:00") which JS
 * would otherwise interpret as local time rather than UTC.
 */
export function parseServerTimestamp(value: string | Date | number | null | undefined): Date | null {
  if (value === null || value === undefined || value === "") return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }
  if (typeof value === "number") {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
  }

  const trimmed = value.trim();
  // If string has date & time without trailing Z or +/-HH:MM offset, treat as UTC
  const hasExplicitTz = /([zZ]|[+-]\d{2}:?\d{2})$/.test(trimmed);
  const normalized = !hasExplicitTz && /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(trimmed)
    ? `${trimmed.replace(" ", "T")}Z`
    : trimmed;

  const parsed = new Date(normalized);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/**
 * Format a timestamp in Indian Standard Time (Asia/Kolkata) with an explicit "IST" label.
 */
export function formatISTDateTime(
  value: string | Date | number | null | undefined,
  options?: { includeSeconds?: boolean; dateOnly?: boolean }
): string {
  const date = parseServerTimestamp(value);
  if (!date) return "—";

  if (options?.dateOnly) {
    const formattedDate = new Intl.DateTimeFormat("en-IN", {
      timeZone: IST_TIMEZONE,
      day: "2-digit",
      month: "short",
      year: "numeric",
    }).format(date);
    return `${formattedDate} IST`;
  }

  const formatted = new Intl.DateTimeFormat("en-IN", {
    timeZone: IST_TIMEZONE,
    day: "2-digit",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    ...(options?.includeSeconds ? { second: "2-digit" } : {}),
    hour12: true,
  }).format(date);

  return `${formatted} IST`;
}

/**
 * Format a Date/timestamp as "YYYY-MM-DDTHH:mm" in Asia/Kolkata for <input type="datetime-local" />.
 */
export function toISTDateTimeLocal(value: string | Date | number = Date.now()): string {
  const date = parseServerTimestamp(value) ?? new Date();
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: IST_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);

  const get = (type: string) => parts.find((p) => p.type === type)?.value || "00";
  const hour = get("hour") === "24" ? "00" : get("hour");
  return `${get("year")}-${get("month")}-${get("day")}T${hour}:${get("minute")}`;
}

/**
 * Convert an IST <input type="datetime-local" /> value ("YYYY-MM-DDTHH:mm")
 * into a UTC ISO-8601 timestamp string for the backend.
 */
export function parseISTDateTimeLocalToISO(istDateTimeLocal: string): string {
  const trimmed = (istDateTimeLocal || "").trim();
  if (!trimmed) {
    throw new Error("Invalid IST date/time value");
  }
  // If already includes timezone info, parse directly
  if (/([zZ]|[+-]\d{2}:?\d{2})$/.test(trimmed)) {
    const d = new Date(trimmed);
    if (Number.isNaN(d.getTime())) throw new Error("Invalid date/time value");
    return d.toISOString();
  }
  const withSeconds = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(trimmed)
    ? `${trimmed}:00`
    : trimmed;
  const d = new Date(`${withSeconds}+05:30`);
  if (Number.isNaN(d.getTime())) {
    throw new Error("Invalid IST date/time value");
  }
  return d.toISOString();
}
