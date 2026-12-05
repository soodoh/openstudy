import { describe, expect, test } from "bun:test";
import type { TtsAudioCue } from "@openstudy/card-runtime";
import {
  createSpeechUtterance,
  resolvePreferredSpeechVoice,
  type SpeechVoiceLike,
} from "./speech-synthesis";

function makeVoice(
  name: string,
  lang: string,
  opts?: { default?: boolean; localService?: boolean },
): SpeechVoiceLike {
  return {
    name,
    lang,
    default: opts?.default ?? false,
    localService: opts?.localService ?? true,
  };
}

describe("speech-synthesis voice resolution & utterance construction", () => {
  const voices: readonly SpeechVoiceLike[] = [
    makeVoice("Google US English", "en-US", { localService: false }),
    makeVoice("Samantha", "en-US", { default: true, localService: true }),
    makeVoice("Daniel", "en-GB", { localService: true }),
    makeVoice("Kyoko", "ja-JP", { localService: true }),
    makeVoice("Google 日本語", "ja-JP", { localService: false }),
    makeVoice("Thomas", "fr-FR", { localService: true }),
  ];

  test("prefers declared voices in order, handling underscores and vendor prefixes", () => {
    expect(
      resolvePreferredSpeechVoice(voices, "ja-JP", ["MissingVoice", "Apple_Kyoko"])?.name,
    ).toBe("Kyoko");
    expect(resolvePreferredSpeechVoice(voices, "en-US", ["Google_US_English"])?.name).toBe(
      "Google US English",
    );
    expect(resolvePreferredSpeechVoice(voices, "fr-FR", ["Thomas"])?.name).toBe("Thomas");
  });

  test("falls back to exact locale (preferring default/local), then base language prefix, then null", () => {
    expect(resolvePreferredSpeechVoice(voices, "en_US", ["Nonexistent"])?.name).toBe("Samantha");
    expect(resolvePreferredSpeechVoice(voices, "en-AU", [])?.name).toBe("Samantha");
    expect(resolvePreferredSpeechVoice(voices, "en-GB", [])?.name).toBe("Daniel");
    expect(resolvePreferredSpeechVoice(voices, "de-DE", [])).toBeNull();
  });

  test("constructs utterance with text, normalized lang, clamped speed, and resolved voice", () => {
    class FakeUtterance {
      text: string;
      lang = "";
      rate = 1;
      voice: SpeechVoiceLike | null = null;
      constructor(text: string) {
        this.text = text;
      }
    }

    const cue: TtsAudioCue = {
      kind: "tts",
      index: 0,
      text: "こんにちは",
      lang: "ja-JP",
      voices: ["Apple_Kyoko"],
      speed: 0.85,
    };

    const utterance = createSpeechUtterance(cue, voices, FakeUtterance);
    expect(utterance.text).toBe("こんにちは");
    expect(utterance.lang).toBe("ja-JP");
    expect(utterance.rate).toBe(0.85);
    expect(utterance.voice?.name).toBe("Kyoko");
  });
});
