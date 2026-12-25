/** Minutes without mouse or keyboard before a session rests; null: it never does. The person chooses, on each device. */
export const REST_CHOICES = [5, 10, null] as const;
export type RestChoice = (typeof REST_CHOICES)[number];

const KEY = 'lremote-rest';

export function savedRest(): RestChoice {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'never' ? null : v === '10' ? 10 : 5;
  } catch {
    return 5;
  }
}
export function saveRest(v: RestChoice): void {
  try {
    localStorage.setItem(KEY, v === null ? 'never' : String(v));
  } catch {
    // Private mode may forbid it; then the choice lasts until the page closes.
  }
}
export const restMs = (v: RestChoice): number | null => (v === null ? null : v * 60_000);
export const restText = (v: RestChoice): string => (v === null ? 'Vĩnh viễn' : `${v} phút`);
