import type { TtsAudioCue } from "@openstudy/card-runtime";

export interface SpeechVoiceLike {
  readonly name: string;
  readonly lang: string;
  readonly default?: boolean;
  readonly localService?: boolean;
}

export interface SpeechUtteranceLike<TVoice extends SpeechVoiceLike = SpeechVoiceLike> {
  text: string;
  lang: string;
  rate: number;
  voice: TVoice | null;
}

export type SpeechUtteranceConstructor<
  TVoice extends SpeechVoiceLike = SpeechVoiceLike,
  TUtterance extends SpeechUtteranceLike<TVoice> = SpeechUtteranceLike<TVoice>,
> = new (text: string) => TUtterance;

function normalizeLocale(raw: string): string {
  return raw.trim().replaceAll("_", "-").toLowerCase();
}

function baseLanguage(normalizedLocale: string): string {
  const dash = normalizedLocale.indexOf("-");
  return dash === -1 ? normalizedLocale : normalizedLocale.slice(0, dash);
}

function normalizeVoiceToken(raw: string): string {
  return raw.trim().replaceAll("_", " ").replace(/\s+/g, " ").toLowerCase();
}

function stripVendorPrefix(normalizedToken: string): string {
  return normalizedToken.replace(/^(apple|microsoft|google|com\.apple\.[^\s]+)\s+/i, "").trim();
}

function voiceMatchesPreference(voiceName: string, preference: string): boolean {
  const normVoice = normalizeVoiceToken(voiceName);
  const normPref = normalizeVoiceToken(preference);
  if (!normPref) {
    return false;
  }
  if (normVoice === normPref) {
    return true;
  }
  const strippedPref = stripVendorPrefix(normPref);
  if (strippedPref && normVoice === strippedPref) {
    return true;
  }
  if (strippedPref && normVoice.includes(strippedPref)) {
    return true;
  }
  return false;
}

function rankFallbackVoice(a: SpeechVoiceLike, b: SpeechVoiceLike): number {
  const defaultDiff = Number(Boolean(b.default)) - Number(Boolean(a.default));
  if (defaultDiff !== 0) {
    return defaultDiff;
  }
  return Number(Boolean(b.localService)) - Number(Boolean(a.localService));
}

/**
 * Resolves the best available browser `SpeechSynthesisVoice` for a TTS cue:
 * 1. Declared preferred voices in order (matching normalized names and vendor-prefixed Anki specs)
 * 2. Exact BCP-47 locale match (preferring default/local voices)
 * 3. Base language prefix match (e.g. `en-AU` -> `en-US`)
 */
export function resolvePreferredSpeechVoice<TVoice extends SpeechVoiceLike>(
  voices: readonly TVoice[],
  lang: string,
  preferredVoices: readonly string[],
): TVoice | null {
  if (voices.length === 0) {
    return null;
  }

  const targetLocale = normalizeLocale(lang);
  const targetBase = targetLocale ? baseLanguage(targetLocale) : "";

  for (const preferred of preferredVoices) {
    const matches = voices.filter((voice) => voiceMatchesPreference(voice.name, preferred));
    if (matches.length === 0) {
      continue;
    }
    if (targetBase) {
      const langScoped = matches.find(
        (voice) => baseLanguage(normalizeLocale(voice.lang)) === targetBase,
      );
      if (langScoped) {
        return langScoped;
      }
    }
    return matches[0] ?? null;
  }

  if (!targetLocale) {
    return null;
  }

  const exactLocaleMatches = voices
    .filter((voice) => normalizeLocale(voice.lang) === targetLocale)
    .sort(rankFallbackVoice);
  if (exactLocaleMatches[0]) {
    return exactLocaleMatches[0];
  }

  const baseLangMatches = voices
    .filter((voice) => baseLanguage(normalizeLocale(voice.lang)) === targetBase)
    .sort(rankFallbackVoice);
  return baseLangMatches[0] ?? null;
}

export function createSpeechUtterance<
  TVoice extends SpeechVoiceLike = SpeechSynthesisVoice,
  TUtterance extends SpeechUtteranceLike<TVoice> = SpeechSynthesisUtterance &
    SpeechUtteranceLike<TVoice>,
>(
  cue: TtsAudioCue,
  voices: readonly TVoice[],
  UtteranceCtor?: SpeechUtteranceConstructor<TVoice, TUtterance>,
): TUtterance {
  const Ctor =
    UtteranceCtor ??
    (typeof SpeechSynthesisUtterance !== "undefined"
      ? (SpeechSynthesisUtterance as unknown as SpeechUtteranceConstructor<TVoice, TUtterance>)
      : undefined);

  if (!Ctor) {
    throw new Error("SpeechSynthesisUtterance is not available in this environment.");
  }

  const utterance = new Ctor(cue.text);
  if (cue.lang) {
    utterance.lang = cue.lang.replaceAll("_", "-");
  }
  const clampedSpeed = Number.isFinite(cue.speed) ? Math.min(10, Math.max(0.1, cue.speed)) : 1;
  utterance.rate = clampedSpeed;

  const matchedVoice = resolvePreferredSpeechVoice(voices, cue.lang, cue.voices);
  if (matchedVoice) {
    utterance.voice = matchedVoice;
  }

  return utterance;
}

export function cancelSpeechSynthesis(synth?: Pick<SpeechSynthesis, "cancel"> | null): void {
  const target =
    synth ??
    (typeof window !== "undefined" && "speechSynthesis" in window ? window.speechSynthesis : null);
  if (!target) {
    return;
  }
  try {
    target.cancel();
  } catch {
    // Ignore browser speechSynthesis cancellation errors
  }
}
