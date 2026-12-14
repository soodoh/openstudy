import { expect, test } from "@playwright/test";

test.describe("Audio/TTS Player Dock, inline <video> & Bluetooth keep-awake browser stories", () => {
  test("plays sequential [sound:] audio, handles P/R shortcuts, seeking, clip selection, in-frame replay triggers, inline <video>, and TTS synthesis with clean cancellation", async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 860 });

    // Instrument browser speechSynthesis so we can assert exact locale, voice, speed, and cancel calls
    await page.addInitScript(() => {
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
          }, 120);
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
          __ttsAudit: {
            getSpoken: () => typeof spoken;
            getCancelCount: () => number;
          };
        }
      ).__ttsAudit = {
        getSpoken: () => spoken.slice(),
        getCancelCount: () => cancelCount,
      };
    });

    const component = await mount("components/audio-player-dock/AudioAndVideoStudyFlow");

    const dock = component.getByTestId("audio-player-dock");
    await expect(dock).toBeVisible();

    // 1. Inline <video controls> renders inside the opaque iframe and decodes real 16x16 WebM metadata
    const frame = component.frameLocator("iframe");
    const videoEl = frame.locator("video.openstudy-inline-video");
    await expect(videoEl).toBeVisible();
    await expect(videoEl).toHaveAttribute("controls", "");
    await expect
      .poll(async () =>
        videoEl.evaluate((v: HTMLVideoElement) => ({
          width: v.videoWidth,
          height: v.videoHeight,
          readyState: v.readyState,
        })),
      )
      .toMatchObject({ width: 16, height: 16 });

    // 2. Sequential autoplay advances from clip 0 (350ms) to clip 1 (1500ms)
    await expect(dock).toHaveAttribute("data-active-cue-index", "1", { timeout: 5_000 });

    // 3. Play/Pause via `P` keyboard shortcut pauses & resumes cleanly
    await page.keyboard.press("p");
    await expect(dock).toHaveAttribute("data-playback-status", "paused");
    await page.keyboard.press("p");
    await expect(dock).toHaveAttribute("data-playback-status", "playing");

    // 4. Seek progress slider updates audio element currentTime
    const slider = component.getByTestId("audio-seek-slider");
    const audioEl = component.getByTestId("host-audio-element");
    await slider.fill("0.75");
    await expect
      .poll(async () => audioEl.evaluate((el: HTMLAudioElement) => el.currentTime))
      .toBeGreaterThanOrEqual(0.5);

    // 5. Replay via `R` restarts from clip 0
    await page.keyboard.press("r");
    await expect(dock).toHaveAttribute("data-active-cue-index", "0");

    // 6. Clip selector selects clip 1 directly
    await component.getByTestId("audio-clip-selector").selectOption("1");
    await expect(dock).toHaveAttribute("data-active-cue-index", "1");

    // 7. In-frame replay trigger button inside opaque iframe sends { type: "playAudio", index: 0 }
    await frame.locator('button[data-openstudy-audio-index="0"]').click();
    await expect(dock).toHaveAttribute("data-active-cue-index", "0");

    // 8. Quick autoplay mute toggle flips aria-pressed cleanly
    const muteBtn = component.getByTestId("audio-autoplay-mute-toggle");
    await expect(muteBtn).toHaveAttribute("aria-pressed", "false");
    await muteBtn.click();
    await expect(muteBtn).toHaveAttribute("aria-pressed", "true");
    await muteBtn.click();
    await expect(muteBtn).toHaveAttribute("aria-pressed", "false");

    // 9. Reveal switches to Back audio (only 1 back clip, clip selector hidden)
    await component.getByRole("button", { name: "Show Answer" }).click();
    await expect(component.getByTestId("audio-clip-selector")).toHaveCount(0);
    await expect(component.getByTestId("audio-single-clip-label")).toHaveText("Audio");

    // 10. Advance to Card 2 (TTS card): invokes browser speechSynthesis sequentially with locale/voice/speed
    await component.getByTestId("rate-button-3").click();
    await expect
      .poll(async () =>
        page.evaluate(() =>
          (
            window as unknown as {
              __ttsAudit: {
                getSpoken: () => Array<{
                  text: string;
                  lang: string;
                  rate: number;
                  voiceName: string | null;
                }>;
              };
            }
          ).__ttsAudit.getSpoken(),
        ),
      )
      .toEqual([
        { text: "こんにちは", lang: "ja-JP", rate: 0.85, voiceName: "Kyoko" },
        { text: "Good afternoon", lang: "en-US", rate: 1.15, voiceName: "Samantha" },
      ]);

    // Replay TTS via `R`, then exit study -> verifies speechSynthesis.cancel() is invoked cleanly
    const cancelsBeforeExit = await page.evaluate(() =>
      (
        window as unknown as { __ttsAudit: { getCancelCount: () => number } }
      ).__ttsAudit.getCancelCount(),
    );
    await page.keyboard.press("r");
    await component.getByRole("button", { name: "Exit study" }).click();
    await expect(component.getByTestId("study-exited-view")).toBeVisible();
    const cancelsAfterExit = await page.evaluate(() =>
      (
        window as unknown as { __ttsAudit: { getCancelCount: () => number } }
      ).__ttsAudit.getCancelCount(),
    );
    expect(cancelsAfterExit).toBeGreaterThan(cancelsBeforeExit);
  });

  test("persists Bluetooth headphone keep-awake preference and initializes/closes Web Audio graph cleanly around study", async ({
    mount,
    page,
  }) => {
    // Track every AudioContext constructed and closed on the page
    await page.addInitScript(() => {
      const NativeAudioContext = window.AudioContext;
      const tracker = { created: 0, closed: 0, active: 0 };
      class TrackedAudioContext extends NativeAudioContext {
        constructor(options?: AudioContextOptions) {
          super(options);
          tracker.created += 1;
          tracker.active += 1;
        }
        override async close(): Promise<void> {
          if (this.state !== "closed") {
            tracker.closed += 1;
            tracker.active = Math.max(0, tracker.active - 1);
          }
          return super.close();
        }
      }
      Object.defineProperty(window, "AudioContext", {
        value: TrackedAudioContext,
        configurable: true,
        writable: true,
      });
      (window as unknown as { __btTracker: typeof tracker }).__btTracker = tracker;
    });

    const component = await mount(
      "components/audio-player-dock/BluetoothKeepAwakeSettingsAndStudy",
    );

    const toggle = component.getByTestId("bluetooth-keep-awake-switch");
    await expect(toggle).toHaveAttribute("aria-checked", "false");

    // Enable keep-awake -> persists to localStorage without opening an AudioContext outside study
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    const stored = await page.evaluate(() =>
      window.localStorage.getItem("openstudy-bluetooth-keep-awake"),
    );
    expect(stored).toBe("true");

    const beforeStudy = await page.evaluate(
      () => (window as unknown as { __btTracker: { created: number; active: number } }).__btTracker,
    );
    expect(beforeStudy.created).toBe(0);
    expect(beforeStudy.active).toBe(0);

    // Enter study -> initializes exactly 1 keep-awake AudioContext
    await component.getByRole("button", { name: "Enter Study" }).click();
    await expect
      .poll(async () =>
        page.evaluate(
          () =>
            (
              window as unknown as {
                __btTracker: { created: number; closed: number; active: number };
              }
            ).__btTracker,
        ),
      )
      .toEqual({ created: 1, closed: 0, active: 1 });

    // Exit study -> tears down and closes AudioContext cleanly with 0 active contexts leaked
    await component.getByRole("button", { name: "Exit study" }).click();
    await expect(component.getByTestId("settings-panel")).toBeVisible();
    await expect
      .poll(async () =>
        page.evaluate(
          () =>
            (
              window as unknown as {
                __btTracker: { created: number; closed: number; active: number };
              }
            ).__btTracker,
        ),
      )
      .toEqual({ created: 1, closed: 1, active: 0 });
  });

  test("shows docked Audio/TTS bar in Note Composer live Card preview when cues exist without range slider overflow", async ({
    mount,
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 860 });
    const component = await mount("components/audio-player-dock/NoteComposerAudioPreview");

    await expect(component.getByTestId("audio-player-dock")).toHaveCount(0);

    await component
      .getByRole("textbox", { name: "Front" })
      .fill("Bonjour [anki:tts lang=fr_FR speed=0.9]Bonjour[/anki:tts]");
    await component.getByRole("textbox", { name: "Back" }).fill("Hello");

    const dock = component.getByTestId("audio-player-dock");
    await expect(dock).toBeVisible();
    await expect(component.getByTestId("tts-meta-badge")).toContainText("fr-FR");
    await expect(component.getByTestId("tts-meta-badge")).toContainText("0.9×");

    // Verify single [sound:] cue in compact preview does not clip time display under Audio pill
    await component
      .getByRole("textbox", { name: "Front" })
      .fill("Listen [sound:openstudy-media://clip1]");
    const timeDisplay = component.getByTestId("audio-time-display");
    const singleClipLabel = component.getByTestId("audio-single-clip-label");
    await expect(timeDisplay).toBeVisible();
    await expect(singleClipLabel).toBeVisible();

    const timeBox = await timeDisplay.boundingBox();
    const labelBox = await singleClipLabel.boundingBox();
    expect(timeBox).not.toBeNull();
    expect(labelBox).not.toBeNull();
    expect(Math.round((timeBox?.x ?? 0) + (timeBox?.width ?? 0))).toBeLessThanOrEqual(
      Math.round(labelBox?.x ?? 0),
    );
  });
});
