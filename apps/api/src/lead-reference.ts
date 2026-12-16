/** Owner-facing reference. Keep it out of public receipts and partner payloads. */
export function leadReference(number: number): string {
  return 'DR-' + String(number).padStart(4, '0');
}

/** null means general search. Zero is an impossible reference, including overflows. */
export function numberFromQuery(input: string): number | null {
  const match = /^(?:dr-?(\d+)|(\d{1,9}))$/i.exec(input.trim());
  if (!match) return null;
  const number = Number(match[1] ?? match[2]);
  return number > 0 && number <= 2147483647 ? number : 0;
}
