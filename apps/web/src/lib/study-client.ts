import type { StudyCardInfoData } from "../server/runtime-registry";
import { ApiError } from "./http-error";

export async function getStudyCardInfoApi(
  cardId: string,
  options?: { readonly signal?: AbortSignal },
): Promise<StudyCardInfoData> {
  const response = await fetch(`/api/study/cards/${encodeURIComponent(cardId)}/info`, {
    credentials: "same-origin",
    ...(options?.signal ? { signal: options.signal } : {}),
  });
  const body = (await response.json().catch(() => null)) as {
    cardInfo?: StudyCardInfoData;
    code?: string;
    error?: string;
  } | null;
  if (!response.ok || !body?.cardInfo) {
    throw new ApiError(body?.error ?? "Could not load Card Info.", {
      status: response.status,
      code: body?.code,
    });
  }
  return body.cardInfo;
}
