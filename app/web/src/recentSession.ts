const STORAGE_KEY = "decexam:last-session";

export function saveRecentSession(pda: string): void {
  localStorage.setItem(STORAGE_KEY, pda);
}

export function loadRecentSession(): string | null {
  return localStorage.getItem(STORAGE_KEY);
}
