import {
  createTestWavBytes,
  createTestWebmVideoBytes,
} from "@openstudy/config/test-media-fixtures";
import { expect, test } from "@playwright/test";
import {
  type ManagedHttpsOpenStudyServer,
  startHttpsOpenStudyServer,
} from "../scripts/https-e2e-harness";
import { attachPageErrorGuard } from "./page-error-guard";

test.describe("Host-owned [sound:] Audio/TTS dock, inline <video> & Bluetooth keep-awake E2E (#49)", () => {
  let server: ManagedHttpsOpenStudyServer;

  test.beforeAll(async () => {
    server = await startHttpsOpenStudyServer({ mode: "local" });
  });

  test.afterAll(async () => {
    await server?.stop();
  });

  test("persists Bluetooth keep-awake in Settings, plays sequential signed [sound:] audio + inline <video> + TTS with clean cancellation, and closes AudioContext on exit", async ({
    browser,
  }) => {
    const adminPassword = "e2e-audio-admin-password-001";

    const bootstrapProc = Bun.spawnSync(
      [
        "bun",
        server.adminScriptPath,
        "create-local-admin",
        "--email",
        "audio-learner@openstudy.test",
        "--name",
        "Audio Learner",
        "--password-stdin",
      ],
      {
        env: { PATH: process.env.PATH ?? "", OPENSTUDY_DATA_DIR: server.dataDir },
        stdin: Buffer.from(`${adminPassword}\n`),
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    expect(bootstrapProc.exitCode).toBe(0);

    const context = await browser.newContext({ ignoreHTTPSErrors: true });
    const page = await context.newPage();
    const guard = attachPageErrorGuard(page);

    // Instrument AudioContext & speechSynthesis before navigation
    await page.addInitScript(() => {
      const NativeAudioContext = window.AudioContext;
      const btTracker = { created: 0, closed: 0, active: 0 };
      class TrackedAudioContext extends NativeAudioContext {
        constructor(options?: AudioContextOptions) {
          super(options);
          btTracker.created += 1;
          btTracker.active += 1;
        }
        override async close(): Promise<void> {
          if (this.state !== "closed") {
            btTracker.closed += 1;
            btTracker.active = Math.max(0, btTracker.active - 1);
          }
          return super.close();
        }
      }
      Object.defineProperty(window, "AudioContext", {
        value: TrackedAudioContext,
        configurable: true,
        writable: true,
      });

      const spoken: Array<{
        text: string;
        lang: string;
        rate: number;
        voiceName: string | null;
      }> = [];
      let cancelCount = 0;
      let pendingTimer: number | null = null;
      let isPaused = false;
      const fakeVoices = [
        { name: "Kyoko", lang: "ja-JP", default: false, localService: true, voiceURI: "Kyoko" },
        {
          name: "Samantha",
          lang: "en-US",
          default: true,
          localService: true,
          voiceURI: "Samantha",
        },
      ];

      class FakeSpeechSynthesisUtterance {
        text: string;
        lang = "";
        rate = 1;
        pitch = 1;
        volume = 1;
        voice: (typeof fakeVoices)[number] | null = null;
        onend: ((ev: Event) => void) | null = null;
        onerror: ((ev: Event) => void) | null = null;
        constructor(text: string) {
          this.text = text;
        }
      }

      const fakeSynth = {
        get speaking() {
          return pendingTimer !== null;
        },
        get pending() {
          return false;
        },
        get paused() {
          return isPaused;
        },
        getVoices() {
          return fakeVoices;
        },
        speak(utterance: FakeSpeechSynthesisUtterance) {
          isPaused = false;
          spoken.push({
            text: utterance.text,
            lang: utterance.lang,
            rate: utterance.rate,
            voiceName: utterance.voice?.name ?? null,
          });
          if (pendingTimer !== null) {
            window.clearTimeout(pendingTimer);
          }
          pendingTimer = window.setTimeout(() => {
            pendingTimer = null;
            utterance.onend?.(new Event("end"));
          }, 150);
        },
        pause() {
          isPaused = true;
        },
        resume() {
          isPaused = false;
        },
        cancel() {
          cancelCount += 1;
          isPaused = false;
          if (pendingTimer !== null) {
            window.clearTimeout(pendingTimer);
            pendingTimer = null;
          }
        },
      };

      Object.defineProperty(window, "SpeechSynthesisUtterance", {
        value: FakeSpeechSynthesisUtterance,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(window, "speechSynthesis", {
        value: fakeSynth,
        configurable: true,
        writable: true,
      });

      (
        window as unknown as {
          __e2eAudioAudit: {
            btTracker: typeof btTracker;
            getSpoken: () => typeof spoken;
            getCancelCount: () => number;
          };
        }
      ).__e2eAudioAudit = {
        btTracker,
        getSpoken: () => spoken.slice(),
        getCancelCount: () => cancelCount,
      };
    });

    // 1. Sign in
    await page.goto(`${server.origin}/sign-in`);
    await page.getByLabel("Email").fill("audio-learner@openstudy.test");
    await page.getByLabel("Password").fill(adminPassword);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL(`${server.origin}/app`);

    // 2. Enable Bluetooth keep-awake in Settings and confirm persistence across reload without leaking AudioContexts
    await page.goto(`${server.origin}/app/settings`);
    const btSwitch = page.getByTestId("bluetooth-keep-awake-switch");
    await expect(btSwitch).toHaveAttribute("aria-checked", "false");
    await btSwitch.click();
    await expect(btSwitch).toHaveAttribute("aria-checked", "true");

    await page.reload();
    await expect(page.getByTestId("bluetooth-keep-awake-switch")).toHaveAttribute(
      "aria-checked",
      "true",
    );
    const btOutsideStudy = await page.evaluate(
      () =>
        (
          window as unknown as {
            __e2eAudioAudit: { btTracker: { created: number; closed: number; active: number } };
          }
        ).__e2eAudioAudit.btTracker,
    );
    expect(btOutsideStudy).toEqual({ created: 0, closed: 0, active: 0 });

    // 3. Upload real WAV audio clips and a real VP8 WebM video clip via /api/media
    const uploadAsset = async (name: string, mimeType: string, buffer: Buffer) => {
      const res = await context.request.post(`${server.origin}/api/media`, {
        headers: { origin: server.origin },
        multipart: { file: { name, mimeType, buffer } },
      });
      expect(res.status()).toBe(201);
      const json = (await res.json()) as { mediaAsset: { id: string }; uri: string };
      return json;
    };

    const frontClip0 = await uploadAsset("front-1.wav", "audio/wav", createTestWavBytes(300, 440));
    const frontClip1 = await uploadAsset("front-2.wav", "audio/wav", createTestWavBytes(1400, 660));
    const backClip0 = await uploadAsset("back-1.wav", "audio/wav", createTestWavBytes(1000, 520));
    const videoClip = await uploadAsset("demo.webm", "video/webm", createTestWebmVideoBytes());

    const overviewRes = await context.request.get(`${server.origin}/api/collection/overview`);
    expect(overviewRes.status()).toBe(200);
    const overviewJson = (await overviewRes.json()) as {
      overview: {
        collection: { id: string };
        defaultDeckId: string;
        noteTypes: Array<{
          id: string;
          builtInKind: string | null;
        }>;
      };
    };

    const basicNoteType = overviewJson.overview.noteTypes.find((nt) => nt.builtInKind === "basic");
    expect(basicNoteType).toBeDefined();

    // Create a custom Standard Note Type with {{tts ...}} on Front + {{FrontSide}}<hr id=answer>{{Back}} on Back
    const ttsNoteTypeId = "nt-e2e-tts";
    const createNtRes = await context.request.post(`${server.origin}/api/collection/commands`, {
      headers: { origin: server.origin },
      data: {
        schemaVersion: 1,
        operationId: "op-create-tts-nt",
        collectionId: overviewJson.overview.collection.id,
        command: {
          type: "note_type.create",
          payload: {
            id: ttsNoteTypeId,
            name: "Basic TTS",
            kind: "standard",
            builtInKind: null,
            css: ".card { font-size: 20px; }",
            fields: [
              {
                id: "f-tts-front",
                name: "Front",
                kind: "rich_text",
                ordinal: 0,
                sticky: false,
                rtl: false,
                isSortField: true,
              },
              {
                id: "f-tts-back",
                name: "Back",
                kind: "rich_text",
                ordinal: 1,
                sticky: false,
                rtl: false,
              },
            ],
            cardTemplates: [
              {
                id: "tpl-tts-1",
                name: "Card 1",
                ordinal: 0,
                frontTemplate: "{{Front}} {{tts ja_JP voices=Apple_Kyoko speed=0.85:Front}}",
                backTemplate: "{{FrontSide}}<hr id=answer>{{Back}}",
                deckOverrideId: null,
              },
            ],
          },
        },
      },
    });
    expect(createNtRes.status()).toBe(200);

    // 4. Create Note 1 (2 front WAV clips + inline video + 1 back WAV clip) and Note 2 (TTS Front + [anki:tts] Back)
    const createNote1Res = await context.request.post(`${server.origin}/api/collection/notes`, {
      headers: { origin: server.origin },
      data: {
        noteTypeId: basicNoteType?.id,
        deckId: overviewJson.overview.defaultDeckId,
        fields: {
          Front: `Listen [sound:${frontClip0.uri}] [sound:${frontClip1.uri}] Watch [sound:${videoClip.uri}]`,
          Back: `Back answer [sound:${backClip0.uri}]`,
        },
        tags: ["audio-e2e"],
        operationId: "op-note-audio-video",
      },
    });
    expect(createNote1Res.status()).toBe(201);

    const createNote2Res = await context.request.post(`${server.origin}/api/collection/notes`, {
      headers: { origin: server.origin },
      data: {
        noteTypeId: ttsNoteTypeId,
        deckId: overviewJson.overview.defaultDeckId,
        fields: {
          Front: "こんにちは",
          Back: "Hello [anki:tts lang=en_US voices=Samantha speed=1.2]Good morning[/anki:tts]",
        },
        tags: ["tts-e2e"],
        operationId: "op-note-tts",
      },
    });
    expect(createNote2Res.status()).toBe(201);

    // 5. Enter Active Review via clicking the Default Deck on /app (real learner flow with user gesture)
    await page.goto(`${server.origin}/app`);
    await page.getByRole("button", { name: /Study Default/i }).click();
    await expect(page).toHaveURL(
      new RegExp(`/app/study\\?deckId=${overviewJson.overview.defaultDeckId}`),
    );

    const dock = page.getByTestId("audio-player-dock");
    await expect(dock).toBeVisible();

    // Bluetooth keep-awake initialized 1 active AudioContext during study
    await expect
      .poll(async () =>
        page.evaluate(
          () =>
            (
              window as unknown as {
                __e2eAudioAudit: { btTracker: { created: number; closed: number; active: number } };
              }
            ).__e2eAudioAudit.btTracker,
        ),
      )
      .toEqual({ created: 1, closed: 0, active: 1 });

    // Card 1: inline <video controls> renders inside opaque iframe via signed capability URL
    const iframe = page.locator("iframe");
    await expect(iframe).toHaveAttribute("sandbox", "allow-scripts");
    const frame = page.frameLocator("iframe");
    const videoEl = frame.locator("video.openstudy-inline-video");
    await expect(videoEl).toBeVisible();
    await expect(videoEl).toHaveAttribute("controls", "");
    const videoSrc = await videoEl.getAttribute("src");
    expect(videoSrc).toContain(`/api/media/${videoClip.mediaAsset.id}?`);
    expect(videoSrc).toContain("sig=");

    await expect
      .poll(async () =>
        videoEl.evaluate((v: HTMLVideoElement) => ({
          width: v.videoWidth,
          height: v.videoHeight,
        })),
      )
      .toEqual({ width: 16, height: 16 });

    // Card 1: sequential audio autoplay plays clip 0 -> clip 1 using signed capability URLs
    await expect(dock).toHaveAttribute("data-active-cue-index", "1", { timeout: 5_000 });
    const hostAudio = page.getByTestId("host-audio-element");
    const activeAudioSrc = await hostAudio.getAttribute("src");
    expect(activeAudioSrc).toContain(`/api/media/${frontClip1.mediaAsset.id}?`);
    expect(activeAudioSrc).toContain("sig=");

    // `P` pauses & resumes cleanly
    await page.keyboard.press("p");
    await expect(dock).toHaveAttribute("data-playback-status", "paused");
    await page.keyboard.press("p");
    await expect(dock).toHaveAttribute("data-playback-status", "playing");

    // Seeking updates currentTime
    await page.getByTestId("audio-seek-slider").fill("0.6");
    await expect
      .poll(async () => hostAudio.evaluate((el: HTMLAudioElement) => el.currentTime))
      .toBeGreaterThanOrEqual(0.4);

    // `R` replays from clip 0
    await page.keyboard.press("r");
    await expect(dock).toHaveAttribute("data-active-cue-index", "0");

    // Clip selector switches to clip 1
    await page.getByTestId("audio-clip-selector").selectOption("1");
    await expect(dock).toHaveAttribute("data-active-cue-index", "1");

    // In-frame replay trigger button switches back to clip 0 over MessageChannel
    await frame.locator('button[data-openstudy-audio-index="0"]').click();
    await expect(dock).toHaveAttribute("data-active-cue-index", "0");

    // Reveal Card 1 Back -> plays Back clip only (no Front audio replayed via FrontSide)
    await page.getByRole("button", { name: "Show Answer" }).click();
    await expect(page.getByTestId("audio-clip-selector")).toHaveCount(0);
    await expect
      .poll(async () => hostAudio.getAttribute("src"))
      .toContain(`/api/media/${backClip0.mediaAsset.id}?`);

    // Rate Good -> advances to Card 2 (TTS card)
    await page.getByTestId("rate-button-3").click();
    await expect
      .poll(async () =>
        page.evaluate(() =>
          (
            window as unknown as {
              __e2eAudioAudit: {
                getSpoken: () => Array<{
                  text: string;
                  lang: string;
                  rate: number;
                  voiceName: string | null;
                }>;
              };
            }
          ).__e2eAudioAudit.getSpoken(),
        ),
      )
      .toEqual([{ text: "こんにちは", lang: "ja-JP", rate: 0.85, voiceName: "Kyoko" }]);

    // Reveal Card 2 Back -> cancels Front TTS, never replays Front TTS via FrontSide, invokes Back [anki:tts]
    const cancelsBeforeReveal = await page.evaluate(() =>
      (
        window as unknown as { __e2eAudioAudit: { getCancelCount: () => number } }
      ).__e2eAudioAudit.getCancelCount(),
    );
    await page.getByRole("button", { name: "Show Answer" }).click();
    await expect
      .poll(async () =>
        page.evaluate(() =>
          (
            window as unknown as {
              __e2eAudioAudit: {
                getSpoken: () => Array<{
                  text: string;
                  lang: string;
                  rate: number;
                  voiceName: string | null;
                }>;
              };
            }
          ).__e2eAudioAudit.getSpoken(),
        ),
      )
      .toEqual([
        { text: "こんにちは", lang: "ja-JP", rate: 0.85, voiceName: "Kyoko" },
        { text: "Good morning", lang: "en-US", rate: 1.2, voiceName: "Samantha" },
      ]);
    const cancelsAfterReveal = await page.evaluate(() =>
      (
        window as unknown as { __e2eAudioAudit: { getCancelCount: () => number } }
      ).__e2eAudioAudit.getCancelCount(),
    );
    expect(cancelsAfterReveal).toBeGreaterThan(cancelsBeforeReveal);

    // Exit study -> cancels TTS and closes Bluetooth keep-awake AudioContext cleanly (0 active)
    await page.getByRole("button", { name: "Exit study" }).click();
    await expect(page).toHaveURL(`${server.origin}/app`);
    await expect
      .poll(async () =>
        page.evaluate(
          () =>
            (
              window as unknown as {
                __e2eAudioAudit: { btTracker: { created: number; closed: number; active: number } };
              }
            ).__e2eAudioAudit.btTracker,
        ),
      )
      .toEqual({ created: 1, closed: 1, active: 0 });

    guard.assertClean();
    await context.close();
  });
});
