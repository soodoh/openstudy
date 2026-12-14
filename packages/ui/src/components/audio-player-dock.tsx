import type { AudioCue, SoundAudioCue, TtsAudioCue } from "@openstudy/card-runtime";
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import { cancelSpeechSynthesis, createSpeechUtterance } from "../lib/speech-synthesis";
import { cn } from "../lib/utils";
import { PauseIcon, PlayIcon, ReplayIcon, VolumeOffIcon, VolumeOnIcon } from "./icons";

export type AudioPlaybackStatus = "idle" | "playing" | "paused" | "ended";

export interface AudioPlayerDockHandle {
  togglePlayPause(): void;
  replay(): void;
  playIndex(index: number): void;
  stop(): void;
}

export interface AudioPlayerDockProps {
  /**
   * Ordered host-owned audio (`[sound:]`) and TTS cues for the active card face.
   */
  readonly cues: readonly AudioCue[];
  /**
   * Identity key for the current face (e.g. `${cardId}:${seed}:${side}`).
   * Changing `faceKey` stops prior audio/TTS cleanly and triggers sequential autoplay if enabled.
   */
  readonly faceKey: string;
  /**
   * Optional map of `mediaAssetId -> signed capability URL` to keep audio URLs fresh.
   */
  readonly mediaUrls?: Readonly<Record<string, string>>;
  /**
   * Automatically play cues sequentially when `faceKey` changes. Defaults to `true`.
   */
  readonly autoplay?: boolean;
  /**
   * Controlled autoplay mute state. When omitted, managed internally.
   */
  readonly autoplayMuted?: boolean;
  readonly onAutoplayMutedChange?: (muted: boolean) => void;
  readonly onPlaybackStateChange?: (state: {
    readonly status: AudioPlaybackStatus;
    readonly activeIndex: number;
  }) => void;
  /**
   * Compact styling for embedded previews (e.g. Note Composer live preview).
   */
  readonly compact?: boolean;
  readonly className?: string;
}

function formatAudioClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) {
    return "0:00";
  }
  const whole = Math.floor(seconds);
  const mins = Math.floor(whole / 60);
  const secs = whole % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

function resolveSoundCueSrc(
  cue: SoundAudioCue,
  mediaUrls?: Readonly<Record<string, string>>,
): string {
  if (cue.mediaAssetId && mediaUrls?.[cue.mediaAssetId]) {
    return mediaUrls[cue.mediaAssetId] ?? cue.src;
  }
  return cue.src;
}

function formatCueLabel(cue: AudioCue, index: number, total: number): string {
  const prefix = total > 1 ? `Clip ${index + 1}/${total}` : "";
  if (cue.kind === "tts") {
    const langTag = cue.lang ? ` (${cue.lang})` : "";
    const label = `TTS${langTag}`;
    return prefix ? `${prefix} · ${label}` : label;
  }
  return prefix ? `${prefix} · Audio` : "Audio";
}

function formatTtsMeta(cue: TtsAudioCue): string {
  const parts: string[] = [];
  if (cue.lang) {
    parts.push(cue.lang);
  }
  if (cue.speed !== 1) {
    parts.push(`${Number(cue.speed.toFixed(2))}×`);
  }
  return parts.length > 0 ? parts.join(" · ") : "Speech";
}

/**
 * Host-owned Audio & TTS playback dock rendered above the Active Review bottom dock
 * and in Card previews whenever the active face has audio or TTS cues (ADR-0010).
 */
export const AudioPlayerDock = forwardRef<AudioPlayerDockHandle, AudioPlayerDockProps>(
  function AudioPlayerDock(
    {
      cues,
      faceKey,
      mediaUrls,
      autoplay = true,
      autoplayMuted: controlledAutoplayMuted,
      onAutoplayMutedChange,
      onPlaybackStateChange,
      compact = false,
      className,
    },
    ref,
  ) {
    const [uncontrolledMuted, setUncontrolledMuted] = useState(false);
    const autoplayMuted =
      controlledAutoplayMuted !== undefined ? controlledAutoplayMuted : uncontrolledMuted;

    const [activeIndex, setActiveIndex] = useState(0);
    const [status, setStatus] = useState<AudioPlaybackStatus>("idle");
    const [currentTime, setCurrentTime] = useState(0);
    const [duration, setDuration] = useState(0);

    const audioRef = useRef<HTMLAudioElement | null>(null);
    const playTokenRef = useRef(0);
    const continueSequenceRef = useRef(false);
    const activeIndexRef = useRef(0);
    const statusRef = useRef<AudioPlaybackStatus>("idle");
    const cuesRef = useRef(cues);
    const mediaUrlsRef = useRef(mediaUrls);
    const autoplayMutedRef = useRef(autoplayMuted);
    const onPlaybackStateChangeRef = useRef(onPlaybackStateChange);

    cuesRef.current = cues;
    mediaUrlsRef.current = mediaUrls;
    autoplayMutedRef.current = autoplayMuted;
    onPlaybackStateChangeRef.current = onPlaybackStateChange;

    const updateStatus = useCallback((nextStatus: AudioPlaybackStatus, nextIndex?: number) => {
      const idx = nextIndex ?? activeIndexRef.current;
      statusRef.current = nextStatus;
      activeIndexRef.current = idx;
      setStatus(nextStatus);
      if (nextIndex !== undefined) {
        setActiveIndex(nextIndex);
      }
      onPlaybackStateChangeRef.current?.({ status: nextStatus, activeIndex: idx });
    }, []);

    const stopPlayback = useCallback(
      (resetToIdle = true) => {
        playTokenRef.current += 1;
        continueSequenceRef.current = false;

        const audioEl = audioRef.current;
        if (audioEl) {
          audioEl.onended = null;
          audioEl.onerror = null;
          audioEl.ontimeupdate = null;
          audioEl.onloadedmetadata = null;
          try {
            audioEl.pause();
          } catch {
            // Ignore pause errors on detached elements
          }
        }

        cancelSpeechSynthesis();

        if (resetToIdle) {
          setCurrentTime(0);
          updateStatus("idle");
        }
      },
      [updateStatus],
    );

    const loadSoundMetadata = useCallback((cue: SoundAudioCue, token: number) => {
      const audioEl = audioRef.current;
      if (!audioEl) {
        return;
      }
      const resolvedSrc = resolveSoundCueSrc(cue, mediaUrlsRef.current);
      if (audioEl.getAttribute("data-loaded-src") !== resolvedSrc) {
        audioEl.setAttribute("data-loaded-src", resolvedSrc);
        audioEl.src = resolvedSrc;
        audioEl.load();
      }
      audioEl.onloadedmetadata = () => {
        if (token !== playTokenRef.current) {
          return;
        }
        const nextDur = Number.isFinite(audioEl.duration) ? audioEl.duration : 0;
        setDuration(nextDur);
      };
    }, []);

    const playCueAt = useCallback(
      (index: number, continueSequence: boolean) => {
        const list = cuesRef.current;
        const cue = list[index];
        if (!cue) {
          stopPlayback(true);
          return;
        }

        // Stop any active audio/TTS and mint a fresh playback token
        playTokenRef.current += 1;
        const token = playTokenRef.current;
        continueSequenceRef.current = continueSequence;

        const audioEl = audioRef.current;
        if (audioEl) {
          audioEl.onended = null;
          audioEl.onerror = null;
          audioEl.ontimeupdate = null;
          try {
            audioEl.pause();
          } catch {
            // Ignore
          }
        }
        cancelSpeechSynthesis();

        setCurrentTime(0);
        setDuration(0);
        updateStatus("playing", index);

        const advanceOrEnd = () => {
          if (token !== playTokenRef.current) {
            return;
          }
          const latestList = cuesRef.current;
          if (continueSequenceRef.current && index + 1 < latestList.length) {
            playCueAt(index + 1, true);
          } else {
            continueSequenceRef.current = false;
            updateStatus("ended", index);
          }
        };

        if (cue.kind === "sound") {
          if (!audioEl) {
            updateStatus("paused", index);
            return;
          }

          const resolvedSrc = resolveSoundCueSrc(cue, mediaUrlsRef.current);
          if (audioEl.getAttribute("data-loaded-src") !== resolvedSrc) {
            audioEl.setAttribute("data-loaded-src", resolvedSrc);
            audioEl.src = resolvedSrc;
          }
          try {
            audioEl.currentTime = 0;
          } catch {
            // May fail before metadata loads; safe to ignore
          }

          audioEl.onloadedmetadata = () => {
            if (token !== playTokenRef.current) {
              return;
            }
            setDuration(Number.isFinite(audioEl.duration) ? audioEl.duration : 0);
          };
          audioEl.ontimeupdate = () => {
            if (token !== playTokenRef.current) {
              return;
            }
            setCurrentTime(Number.isFinite(audioEl.currentTime) ? audioEl.currentTime : 0);
            if (Number.isFinite(audioEl.duration) && audioEl.duration > 0) {
              setDuration(audioEl.duration);
            }
          };
          audioEl.onended = () => {
            if (token !== playTokenRef.current) {
              return;
            }
            if (Number.isFinite(audioEl.duration) && audioEl.duration > 0) {
              setCurrentTime(audioEl.duration);
              setDuration(audioEl.duration);
            }
            advanceOrEnd();
          };
          audioEl.onerror = () => {
            if (token !== playTokenRef.current) {
              return;
            }
            updateStatus("paused", index);
          };

          const playResult = audioEl.play();
          if (playResult && typeof playResult.catch === "function") {
            void playResult.catch(() => {
              if (token !== playTokenRef.current) {
                return;
              }
              // Autoplay blocked by browser policy or element interrupted: stay paused cleanly
              updateStatus("paused", index);
            });
          }
          return;
        }

        // TTS cue via browser window.speechSynthesis
        const synth =
          typeof window !== "undefined" && "speechSynthesis" in window
            ? window.speechSynthesis
            : null;
        if (!synth || typeof SpeechSynthesisUtterance === "undefined") {
          updateStatus("paused", index);
          return;
        }

        const voices = typeof synth.getVoices === "function" ? synth.getVoices() : [];
        const utterance = createSpeechUtterance(cue, voices);

        utterance.onend = () => {
          advanceOrEnd();
        };
        utterance.onerror = () => {
          if (token !== playTokenRef.current) {
            return;
          }
          updateStatus("paused", index);
        };

        try {
          synth.speak(utterance);
        } catch {
          if (token === playTokenRef.current) {
            updateStatus("paused", index);
          }
        }
      },
      [stopPlayback, updateStatus],
    );

    const togglePlayPause = useCallback(() => {
      const list = cuesRef.current;
      if (list.length === 0) {
        return;
      }
      const currentIdx = Math.min(activeIndexRef.current, list.length - 1);
      const activeCue = list[currentIdx];
      if (!activeCue) {
        return;
      }

      if (statusRef.current === "playing") {
        if (activeCue.kind === "sound") {
          try {
            audioRef.current?.pause();
          } catch {
            // Ignore
          }
          updateStatus("paused", currentIdx);
          return;
        }
        const synth =
          typeof window !== "undefined" && "speechSynthesis" in window
            ? window.speechSynthesis
            : null;
        if (synth && typeof synth.pause === "function") {
          try {
            synth.pause();
          } catch {
            cancelSpeechSynthesis(synth);
          }
        }
        updateStatus("paused", currentIdx);
        return;
      }

      if (statusRef.current === "paused") {
        if (activeCue.kind === "sound") {
          const audioEl = audioRef.current;
          const resolvedSrc = resolveSoundCueSrc(activeCue, mediaUrlsRef.current);
          if (audioEl && audioEl.getAttribute("data-loaded-src") === resolvedSrc) {
            const token = playTokenRef.current;
            updateStatus("playing", currentIdx);
            const promise = audioEl.play();
            if (promise && typeof promise.catch === "function") {
              void promise.catch(() => {
                if (token === playTokenRef.current) {
                  updateStatus("paused", currentIdx);
                }
              });
            }
            return;
          }
          playCueAt(currentIdx, continueSequenceRef.current);
          return;
        }

        const synth =
          typeof window !== "undefined" && "speechSynthesis" in window
            ? window.speechSynthesis
            : null;
        if (synth?.paused && typeof synth.resume === "function") {
          try {
            synth.resume();
            updateStatus("playing", currentIdx);
            return;
          } catch {
            // Fall through to replay cleanly
          }
        }
        playCueAt(currentIdx, continueSequenceRef.current);
        return;
      }

      // idle or ended -> start playing (restart from 0 if sequence already ended at last clip)
      const startIndex =
        statusRef.current === "ended" && currentIdx >= list.length - 1 ? 0 : currentIdx;
      playCueAt(startIndex, true);
    }, [playCueAt, updateStatus]);

    const replay = useCallback(() => {
      if (cuesRef.current.length === 0) {
        return;
      }
      playCueAt(0, true);
    }, [playCueAt]);

    const playIndex = useCallback(
      (index: number) => {
        if (index < 0 || index >= cuesRef.current.length) {
          return;
        }
        playCueAt(index, false);
      },
      [playCueAt],
    );

    const handleSeek = useCallback(
      (nextSeconds: number) => {
        const list = cuesRef.current;
        const currentIdx = Math.min(activeIndexRef.current, list.length - 1);
        const activeCue = list[currentIdx];
        if (activeCue?.kind !== "sound") {
          return;
        }
        const audioEl = audioRef.current;
        if (!audioEl) {
          return;
        }
        const resolvedSrc = resolveSoundCueSrc(activeCue, mediaUrlsRef.current);
        if (audioEl.getAttribute("data-loaded-src") !== resolvedSrc) {
          audioEl.setAttribute("data-loaded-src", resolvedSrc);
          audioEl.src = resolvedSrc;
        }
        const maxDuration =
          Number.isFinite(audioEl.duration) && audioEl.duration > 0 ? audioEl.duration : duration;
        const clamped = Math.max(
          0,
          maxDuration > 0 ? Math.min(nextSeconds, maxDuration) : nextSeconds,
        );
        try {
          audioEl.currentTime = clamped;
        } catch {
          // Ignore seek errors before metadata is ready
        }
        setCurrentTime(clamped);
      },
      [duration],
    );

    const handleToggleAutoplayMute = useCallback(() => {
      const nextMuted = !autoplayMutedRef.current;
      if (controlledAutoplayMuted === undefined) {
        setUncontrolledMuted(nextMuted);
      }
      onAutoplayMutedChange?.(nextMuted);
    }, [controlledAutoplayMuted, onAutoplayMutedChange]);

    useImperativeHandle(
      ref,
      () => ({
        togglePlayPause,
        replay,
        playIndex,
        stop: () => stopPlayback(true),
      }),
      [togglePlayPause, replay, playIndex, stopPlayback],
    );

    // Reset and trigger sequential autoplay whenever faceKey changes (Front mount, Back reveal, next Card)
    useEffect(() => {
      if (!faceKey || cues.length === 0) {
        stopPlayback(true);
        setActiveIndex(0);
        activeIndexRef.current = 0;
        setDuration(0);
        return;
      }

      stopPlayback(true);
      setActiveIndex(0);
      activeIndexRef.current = 0;
      setDuration(0);

      if (autoplay && !autoplayMutedRef.current) {
        playCueAt(0, true);
      } else {
        const firstCue = cues[0];
        if (firstCue?.kind === "sound") {
          loadSoundMetadata(firstCue, playTokenRef.current);
        }
      }

      return () => {
        stopPlayback(false);
      };
    }, [faceKey, cues, autoplay, playCueAt, stopPlayback, loadSoundMetadata]);

    // Ensure clean teardown on unmount
    useEffect(() => {
      return () => {
        stopPlayback(false);
        const audioEl = audioRef.current;
        if (audioEl) {
          audioEl.removeAttribute("src");
          audioEl.removeAttribute("data-loaded-src");
        }
      };
    }, [stopPlayback]);

    if (cues.length === 0) {
      return null;
    }

    const safeIndex = Math.min(activeIndex, cues.length - 1);
    const activeCue = cues[safeIndex] ?? cues[0];
    const isPlaying = status === "playing";
    const isSoundCue = activeCue?.kind === "sound";

    return (
      <section
        aria-label="Audio and speech controls"
        data-testid="audio-player-dock"
        data-playback-status={status}
        data-active-cue-index={safeIndex}
        data-active-cue-kind={activeCue?.kind ?? "sound"}
        className={cn(
          "flex flex-wrap items-center gap-2 rounded-xl border border-border bg-card/95 text-card-foreground shadow-xs",
          compact ? "px-2.5 py-2 text-xs" : "px-3 py-2 text-sm",
          className,
        )}
      >
        {/* Hidden host-owned audio element */}
        {/* biome-ignore lint/a11y/useMediaCaption: Host-owned audio cue player; captions are rendered inside the card face */}
        <audio
          ref={audioRef}
          data-testid="host-audio-element"
          preload="metadata"
          className="hidden"
        />

        {/* Play / Pause (P) */}
        <button
          type="button"
          data-testid="audio-play-pause-button"
          aria-label={isPlaying ? "Pause audio" : "Play audio"}
          title={isPlaying ? "Pause (P)" : "Play (P)"}
          onClick={togglePlayPause}
          className={cn(
            "inline-flex shrink-0 items-center justify-center gap-1 rounded-lg border border-border bg-background font-medium text-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            compact ? "min-h-9 px-2.5 text-xs" : "min-h-11 min-w-11 px-3 text-xs sm:text-sm",
          )}
        >
          {isPlaying ? <PauseIcon className="h-3.5 w-3.5" /> : <PlayIcon className="h-3.5 w-3.5" />}
          <span>{isPlaying ? "Pause" : "Play"}</span>
          {!compact ? (
            <kbd className="hidden rounded border border-border px-1 font-mono text-[10px] text-muted-foreground sm:inline">
              P
            </kbd>
          ) : null}
        </button>

        {/* Replay (R) */}
        <button
          type="button"
          data-testid="audio-replay-button"
          aria-label="Replay audio"
          title="Replay (R)"
          onClick={replay}
          className={cn(
            "inline-flex shrink-0 items-center justify-center gap-1 rounded-lg border border-border bg-background font-medium text-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            compact ? "min-h-9 px-2 text-xs" : "min-h-11 min-w-11 px-2.5 text-xs sm:text-sm",
          )}
        >
          <ReplayIcon className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">Replay</span>
          {!compact ? (
            <kbd className="hidden rounded border border-border px-1 font-mono text-[10px] text-muted-foreground sm:inline">
              R
            </kbd>
          ) : null}
        </button>

        {/* Scrub / Seek progress bar */}
        <div className="flex min-w-[120px] flex-1 items-center gap-2">
          {isSoundCue ? (
            <>
              <input
                type="range"
                data-testid="audio-seek-slider"
                aria-label="Seek audio progress"
                min={0}
                max={duration > 0 ? duration : 1}
                step={0.01}
                value={duration > 0 ? Math.min(currentTime, duration) : 0}
                onChange={(event) => handleSeek(Number(event.target.value))}
                className="h-2 min-w-0 flex-1 cursor-pointer accent-primary"
              />
              <span
                data-testid="audio-time-display"
                className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground"
              >
                {formatAudioClock(currentTime)} / {formatAudioClock(duration)}
              </span>
            </>
          ) : activeCue ? (
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <span
                data-testid="tts-meta-badge"
                className="shrink-0 rounded-md bg-secondary px-2 py-0.5 font-mono text-[11px] font-medium text-secondary-foreground"
              >
                {formatTtsMeta(activeCue)}
              </span>
              <span className="min-w-0 truncate text-xs text-muted-foreground">
                {activeCue.text}
              </span>
            </div>
          ) : null}
        </div>

        {/* Clip selector for multi-cue faces */}
        {cues.length > 1 ? (
          <select
            data-testid="audio-clip-selector"
            aria-label="Select audio clip"
            value={safeIndex}
            onChange={(event) => playIndex(Number(event.target.value))}
            className={cn(
              "shrink-0 rounded-lg border border-input bg-background px-2 text-xs font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
              compact ? "min-h-9" : "min-h-11",
            )}
          >
            {cues.map((cue, idx) => (
              <option key={`${cue.kind}-${cue.index}`} value={idx}>
                {formatCueLabel(cue, idx, cues.length)}
              </option>
            ))}
          </select>
        ) : activeCue ? (
          <span
            data-testid="audio-single-clip-label"
            className="hidden shrink-0 rounded-md bg-secondary px-2 py-1 text-[11px] font-medium text-secondary-foreground sm:inline-block"
          >
            {formatCueLabel(activeCue, 0, 1)}
          </span>
        ) : null}

        {/* Quick Autoplay Mute toggle */}
        <button
          type="button"
          data-testid="audio-autoplay-mute-toggle"
          aria-pressed={autoplayMuted}
          aria-label={autoplayMuted ? "Unmute autoplay" : "Mute autoplay"}
          title={
            autoplayMuted
              ? "Autoplay muted — click to enable automatic playback"
              : "Autoplay on — click to mute automatic playback"
          }
          onClick={handleToggleAutoplayMute}
          className={cn(
            "inline-flex shrink-0 items-center justify-center gap-1 rounded-lg border px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
            compact ? "min-h-9" : "min-h-11 min-w-11",
            autoplayMuted
              ? "border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-200"
              : "border-border bg-background text-muted-foreground hover:bg-accent hover:text-accent-foreground",
          )}
        >
          {autoplayMuted ? (
            <VolumeOffIcon className="h-3.5 w-3.5" />
          ) : (
            <VolumeOnIcon className="h-3.5 w-3.5" />
          )}
          <span className="hidden md:inline">{autoplayMuted ? "Muted" : "Autoplay"}</span>
        </button>
      </section>
    );
  },
);
