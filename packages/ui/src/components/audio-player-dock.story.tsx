import type { AudioCue } from "@openstudy/card-runtime";
import { type NoteType, STANDARD_BUILTIN_NOTE_TYPES } from "@openstudy/domain";
import { useMemo, useState } from "react";
import {
  ActiveReview,
  type ActiveReviewCardFront,
  type ActiveReviewRatingPreviews,
  type ActiveReviewRevealState,
} from "./active-review";
import { BluetoothKeepAwakeSwitch } from "./bluetooth-keep-awake-switch";
import { Button } from "./button";
import { StandardNoteComposer } from "./standard-note-composer";
import { ThemeProvider } from "./theme-provider";

const WEBM_VP8_16X16_DATA_URL =
  "data:video/webm;base64,GkXfo59ChoEBQveBAULygQRC84EIQoKEd2VibUKHgQRChYECGFOAZwEAAAAAAAFbEU2bdLlNu4tTq4QVSalmU6yBbk27i1OrhBZUrmtTrIGTTbuLU6uEH0O2dVOsgdRNu4xTq4QcU7trU6yCAUnsrgAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAVSalmoCrXsYMPQkBEiYQ/gAAATYCGQ2hyb21lV0GGQ2hyb21lFlSua7yuuteBAXPFh9bM3fnSEzaDgQFV7oEBhoVWX1ZQOOCdsIEQuoEQU8CBAVWwkFWxgQFVuYECVbqBDVW7gQEfQ7Z1AQAAAAAAAGnngQCg5KG5gQAAAHACAJ0BKhAAEAAABwiFhYiZhIgBJBATrVAQZe5w/vFyD/gN18W0y//wnX/+E6//wnX/8IwAdaGmpqTugQGlnxACAJ0BKhAAEAAABwiFhYiZhIgBJBAAYGsA/v+6gwAcU7trjbuLs4EAt4b3gQHxgdQ=";

function createBrowserWavDataUrl(durationMs: number, frequencyHz: number): string {
  const sampleRate = 8000;
  const numSamples = Math.max(1, Math.round((sampleRate * durationMs) / 1000));
  const dataSize = numSamples * 2;
  const bytes = new Uint8Array(44 + dataSize);
  const view = new DataView(bytes.buffer);
  const writeAscii = (offset: number, value: string) => {
    for (let i = 0; i < value.length; i += 1) {
      view.setUint8(offset + i, value.charCodeAt(i));
    }
  };
  writeAscii(0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(8, "WAVE");
  writeAscii(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeAscii(36, "data");
  view.setUint32(40, dataSize, true);

  const amplitude = 0.2 * 32767;
  for (let i = 0; i < numSamples; i += 1) {
    const sample = Math.round(amplitude * Math.sin((2 * Math.PI * frequencyHz * i) / sampleRate));
    view.setInt16(44 + i * 2, sample, true);
  }

  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i] ?? 0);
  }
  return `data:audio/wav;base64,${btoa(binary)}`;
}

const SAMPLE_PREVIEWS: ActiveReviewRatingPreviews = {
  1: {
    rating: 1,
    label: "1m",
    intervalKind: "intraday",
    delayMs: 60_000,
    intervalDays: null,
    dueAt: Date.now() + 60_000,
    dueDay: null,
  },
  2: {
    rating: 2,
    label: "6m",
    intervalKind: "intraday",
    delayMs: 360_000,
    intervalDays: null,
    dueAt: Date.now() + 360_000,
    dueDay: null,
  },
  3: {
    rating: 3,
    label: "10m",
    intervalKind: "intraday",
    delayMs: 600_000,
    intervalDays: null,
    dueAt: Date.now() + 600_000,
    dueDay: null,
  },
  4: {
    rating: 4,
    label: "4d",
    intervalKind: "interday",
    delayMs: null,
    intervalDays: 4,
    dueAt: null,
    dueDay: "2026-06-19",
  },
};

export function AudioAndVideoStudyFlow() {
  const clips = useMemo(
    () => ({
      frontClip0: createBrowserWavDataUrl(350, 440),
      frontClip1: createBrowserWavDataUrl(1500, 660),
      backClip0: createBrowserWavDataUrl(1200, 520),
    }),
    [],
  );

  const cards = useMemo<
    Array<{
      readonly front: ActiveReviewCardFront;
      readonly backHtml: string;
      readonly backAudio: readonly AudioCue[];
    }>
  >(
    () => [
      {
        front: {
          cardId: "card-audio-1",
          noteId: "note-audio-1",
          homeDeckPath: "Languages::Audio",
          noteTypeName: "Basic",
          templateName: "Card 1",
          seed: "card-audio-1:0",
          frontHtml: [
            '<div class="prompt">Listen &amp; Watch</div>',
            '<div class="triggers">',
            '<button type="button" class="openstudy-audio-replay" data-openstudy-audio-index="0" data-openstudy-audio-kind="sound" aria-label="Replay audio 1"><span class="openstudy-audio-replay-icon" aria-hidden="true">&#9654;</span><span class="openstudy-audio-replay-label">Audio 1</span></button>',
            '<button type="button" class="openstudy-audio-replay" data-openstudy-audio-index="1" data-openstudy-audio-kind="sound" aria-label="Replay audio 2"><span class="openstudy-audio-replay-icon" aria-hidden="true">&#9654;</span><span class="openstudy-audio-replay-label">Audio 2</span></button>',
            "</div>",
            `<video class="openstudy-inline-video" controls playsinline preload="metadata" src="${WEBM_VP8_16X16_DATA_URL}"></video>`,
          ].join(""),
          css: ".prompt { font-size: 20px; font-weight: 600; margin-bottom: 10px; }",
          frontAudio: [
            { kind: "sound", index: 0, src: clips.frontClip0, mediaAssetId: "aud-front-0" },
            { kind: "sound", index: 1, src: clips.frontClip1, mediaAssetId: "aud-front-1" },
          ],
          hasTypeIn: false,
          maxAnswerSeconds: 60,
        },
        backHtml:
          '<div class="prompt">Listen &amp; Watch</div><hr id=answer><div class="answer">Back audio answer</div><button type="button" class="openstudy-audio-replay" data-openstudy-audio-index="0" data-openstudy-audio-kind="sound" aria-label="Replay audio 1"><span class="openstudy-audio-replay-icon" aria-hidden="true">&#9654;</span><span class="openstudy-audio-replay-label">Audio 1</span></button>',
        backAudio: [{ kind: "sound", index: 0, src: clips.backClip0, mediaAssetId: "aud-back-0" }],
      },
      {
        front: {
          cardId: "card-tts-2",
          noteId: "note-tts-2",
          homeDeckPath: "Languages::Audio",
          noteTypeName: "Basic",
          templateName: "Card 1",
          seed: "card-tts-2:0",
          frontHtml:
            '<div class="prompt">こんにちは</div><button type="button" class="openstudy-audio-replay" data-openstudy-audio-index="0" data-openstudy-audio-kind="tts" aria-label="Replay speech 1"><span class="openstudy-audio-replay-icon" aria-hidden="true">&#9654;</span><span class="openstudy-audio-replay-label">TTS 1</span></button>',
          css: ".prompt { font-size: 24px; font-weight: 600; }",
          frontAudio: [
            {
              kind: "tts",
              index: 0,
              text: "こんにちは",
              lang: "ja-JP",
              voices: ["Apple_Kyoko"],
              speed: 0.85,
            },
            {
              kind: "tts",
              index: 1,
              text: "Good afternoon",
              lang: "en-US",
              voices: ["Samantha"],
              speed: 1.15,
            },
          ],
          hasTypeIn: false,
          maxAnswerSeconds: 60,
        },
        backHtml: '<div class="prompt">こんにちは</div><hr id=answer><div>Hello</div>',
        backAudio: [],
      },
    ],
    [clips],
  );

  const [queueIndex, setQueueIndex] = useState(0);
  const [reveal, setReveal] = useState<ActiveReviewRevealState | null>(null);
  const [exited, setExited] = useState(false);

  const activeEntry = queueIndex < cards.length ? cards[queueIndex] : null;

  if (exited) {
    return (
      <ThemeProvider>
        <div className="p-6" data-testid="study-exited-view">
          <p className="text-sm font-medium">Exited study cleanly</p>
        </div>
      </ThemeProvider>
    );
  }

  return (
    <ThemeProvider>
      <ActiveReview
        deckName="Audio"
        deckPath="Languages::Audio"
        status={activeEntry ? "active" : "caught_up"}
        counts={{
          newCount: Math.max(0, cards.length - queueIndex),
          learnCount: 0,
          dueCount: 0,
          totalDue: Math.max(0, cards.length - queueIndex),
        }}
        totalCardsInDeck={cards.length}
        card={activeEntry?.front ?? null}
        reveal={reveal}
        nextWaitingLearningDueAt={null}
        waitingLearningCount={0}
        undoStack={[]}
        onExit={() => setExited(true)}
        onReveal={({ cardId }) => {
          if (!activeEntry || activeEntry.front.cardId !== cardId) {
            return;
          }
          setReveal({
            cardId,
            backHtml: activeEntry.backHtml,
            backCss: activeEntry.front.css,
            backAudio: activeEntry.backAudio,
            attemptId: null,
            gradingResult: null,
            ratingPreviews: SAMPLE_PREVIEWS,
          });
        }}
        onRate={() => {
          setReveal(null);
          setQueueIndex((prev) => prev + 1);
        }}
        onCardAction={() => undefined}
        onUndo={() => undefined}
        onStudyEarly={() => undefined}
        onOpenCardInfo={() => undefined}
        onCloseCardInfo={() => undefined}
      />
    </ThemeProvider>
  );
}

export function BluetoothKeepAwakeSettingsAndStudy() {
  const [studying, setStudying] = useState(false);

  const simpleCard: ActiveReviewCardFront = {
    cardId: "card-bt-1",
    noteId: "note-bt-1",
    homeDeckPath: "Audio::Bluetooth",
    noteTypeName: "Basic",
    templateName: "Card 1",
    seed: "card-bt-1:0",
    frontHtml: "<div>Bluetooth keep-awake study card</div>",
    css: "",
    frontAudio: [],
    hasTypeIn: false,
    maxAnswerSeconds: 60,
  };

  return (
    <ThemeProvider>
      {studying ? (
        <ActiveReview
          deckName="Bluetooth"
          deckPath="Audio::Bluetooth"
          status="active"
          counts={{ newCount: 1, learnCount: 0, dueCount: 0, totalDue: 1 }}
          totalCardsInDeck={1}
          card={simpleCard}
          reveal={null}
          nextWaitingLearningDueAt={null}
          waitingLearningCount={0}
          undoStack={[]}
          onExit={() => setStudying(false)}
          onReveal={() => undefined}
          onRate={() => undefined}
          onCardAction={() => undefined}
          onUndo={() => undefined}
          onStudyEarly={() => undefined}
          onOpenCardInfo={() => undefined}
          onCloseCardInfo={() => undefined}
        />
      ) : (
        <div className="mx-auto max-w-xl space-y-6 p-6" data-testid="settings-panel">
          <div className="rounded-xl border border-border bg-card p-5">
            <BluetoothKeepAwakeSwitch />
          </div>
          <Button type="button" onClick={() => setStudying(true)}>
            Enter Study
          </Button>
        </div>
      )}
    </ThemeProvider>
  );
}

const PREVIEW_NOTE_TYPES: NoteType[] = STANDARD_BUILTIN_NOTE_TYPES.map((spec, typeIdx) => ({
  id: `nt-${spec.builtInKind}`,
  collectionId: "col-preview",
  name: spec.name,
  kind: spec.kind,
  builtInKind: spec.builtInKind,
  css: spec.css,
  fields: spec.fields.map((field, ordinal) => ({
    id: `f-${typeIdx}-${ordinal}`,
    name: field.name,
    kind: field.kind,
    ordinal,
    sticky: field.sticky,
    rtl: field.rtl,
    ...(field.isSortField !== undefined ? { isSortField: field.isSortField } : {}),
  })),
  cardTemplates: spec.cardTemplates.map((tpl, ordinal) => ({
    id: `tpl-${spec.builtInKind}-${ordinal}`,
    noteTypeId: `nt-${spec.builtInKind}`,
    name: tpl.name,
    ordinal,
    frontTemplate: tpl.frontTemplate,
    backTemplate: tpl.backTemplate,
    deckOverrideId: null,
  })),
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_000,
}));

export function NoteComposerAudioPreview() {
  return (
    <ThemeProvider>
      <div className="mx-auto max-w-5xl p-4">
        <StandardNoteComposer
          noteTypes={PREVIEW_NOTE_TYPES}
          decks={[{ id: "deck-default", name: "Default", path: "Default" }]}
          onSubmit={async () => ({ noteId: "note-1", cardCount: 1, deckPath: "Default" })}
        />
      </div>
    </ThemeProvider>
  );
}
