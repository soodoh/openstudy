export type LastActiveStudyTarget =
  | {
      readonly kind: "deck";
      readonly deckId: string;
    }
  | {
      readonly kind: "filtered_deck";
      readonly filteredDeckId: string;
    };

export const LAST_ACTIVE_STUDY_COOKIE = "openstudy_last_study";
const STORAGE_KEY_PREFIX = "openstudy:last-active-study:";
const COOKIE_MAX_AGE_SECONDS = 30 * 24 * 60 * 60;

interface StoredStudyTargetEnvelope {
  readonly userId: string;
  readonly target: LastActiveStudyTarget;
}

function isValidLastActiveStudyTarget(value: unknown): value is LastActiveStudyTarget {
  if (!value || typeof value !== "object") {
    return false;
  }
  const record = value as Record<string, unknown>;
  if (record.kind === "deck") {
    return typeof record.deckId === "string" && record.deckId.trim().length > 0;
  }
  if (record.kind === "filtered_deck") {
    return typeof record.filteredDeckId === "string" && record.filteredDeckId.trim().length > 0;
  }
  return false;
}

export function serializeLastActiveStudyCookieValue(
  userId: string,
  target: LastActiveStudyTarget,
): string {
  const payload: StoredStudyTargetEnvelope = { userId, target };
  return encodeURIComponent(JSON.stringify(payload));
}

export function parseLastActiveStudyCookieValue(
  rawValue: string | null | undefined,
  expectedUserId: string,
): LastActiveStudyTarget | null {
  if (!rawValue) {
    return null;
  }
  try {
    const decoded = decodeURIComponent(rawValue);
    const parsed = JSON.parse(decoded) as Partial<StoredStudyTargetEnvelope> | null;
    if (
      !parsed ||
      typeof parsed !== "object" ||
      parsed.userId !== expectedUserId ||
      !isValidLastActiveStudyTarget(parsed.target)
    ) {
      return null;
    }
    return parsed.target;
  } catch {
    return null;
  }
}

export function readLastActiveStudyTargetFromCookieHeader(
  cookieHeader: string | null | undefined,
  expectedUserId: string,
): LastActiveStudyTarget | null {
  if (!cookieHeader) {
    return null;
  }
  const parts = cookieHeader.split(";");
  for (const part of parts) {
    const eqIndex = part.indexOf("=");
    if (eqIndex <= 0) {
      continue;
    }
    const name = part.slice(0, eqIndex).trim();
    if (name !== LAST_ACTIVE_STUDY_COOKIE) {
      continue;
    }
    const value = part.slice(eqIndex + 1).trim();
    return parseLastActiveStudyCookieValue(value, expectedUserId);
  }
  return null;
}

export function readLastActiveStudyTargetFromStorage(userId: string): LastActiveStudyTarget | null {
  if (typeof window === "undefined") {
    return null;
  }
  try {
    const raw = window.localStorage.getItem(`${STORAGE_KEY_PREFIX}${userId}`);
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw) as unknown;
    return isValidLastActiveStudyTarget(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function clearLastActiveStudyTarget(userId: string): void {
  try {
    window.localStorage.removeItem(`${STORAGE_KEY_PREFIX}${userId}`);
  } catch {
    // The browser may restrict access to localStorage.
  }
  if (readLastActiveStudyTargetFromCookieHeader(document.cookie, userId)) {
    // biome-ignore lint/suspicious/noDocumentCookie: Expire only this User's cookie without yielding between the ownership check and deletion.
    document.cookie = `${LAST_ACTIVE_STUDY_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax`;
  }
}

interface CookieStoreLike {
  set(options: {
    readonly name: string;
    readonly value: string;
    readonly path?: string;
    readonly sameSite?: "strict" | "lax" | "none";
    readonly expires?: number;
  }): Promise<void>;
}

export function writeLastActiveStudyTarget(userId: string, target: LastActiveStudyTarget): void {
  if (typeof window === "undefined") {
    return;
  }
  try {
    window.localStorage.setItem(`${STORAGE_KEY_PREFIX}${userId}`, JSON.stringify(target));
  } catch {
    // Ignore storage quota or private-mode errors
  }
  try {
    const cookieStore = (window as unknown as { cookieStore?: CookieStoreLike }).cookieStore;
    if (cookieStore && typeof cookieStore.set === "function") {
      const value = serializeLastActiveStudyCookieValue(userId, target);
      void cookieStore.set({
        name: LAST_ACTIVE_STUDY_COOKIE,
        value,
        path: "/",
        sameSite: "lax",
        expires: Date.now() + COOKIE_MAX_AGE_SECONDS * 1000,
      });
    }
  } catch {
    // Ignore cookie write errors
  }
}
