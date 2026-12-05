import { useEffect, useId, useState } from "react";
import {
  BLUETOOTH_KEEP_AWAKE_EVENT,
  BLUETOOTH_KEEP_AWAKE_STORAGE_KEY,
  readStoredBluetoothKeepAwake,
  writeStoredBluetoothKeepAwake,
} from "../lib/bluetooth-keep-awake";
import { cn } from "../lib/utils";

export interface BluetoothKeepAwakeSwitchProps {
  readonly className?: string;
  readonly onChange?: (enabled: boolean) => void;
}

/**
 * Accessible toggle for the persisted Web Audio API Bluetooth headphone keep-awake preference.
 */
export function BluetoothKeepAwakeSwitch({ className, onChange }: BluetoothKeepAwakeSwitchProps) {
  const id = useId();
  const [enabled, setEnabled] = useState(false);

  // Hydrate persisted browser preference client-side to avoid SSR mismatch
  useEffect(() => {
    setEnabled(readStoredBluetoothKeepAwake());

    const handleCustom = (event: Event) => {
      const detail = (event as CustomEvent<boolean>).detail;
      if (typeof detail === "boolean") {
        setEnabled(detail);
      }
    };
    const handleStorage = (event: StorageEvent) => {
      if (event.key === BLUETOOTH_KEEP_AWAKE_STORAGE_KEY) {
        setEnabled(readStoredBluetoothKeepAwake());
      }
    };

    window.addEventListener(BLUETOOTH_KEEP_AWAKE_EVENT, handleCustom);
    window.addEventListener("storage", handleStorage);
    return () => {
      window.removeEventListener(BLUETOOTH_KEEP_AWAKE_EVENT, handleCustom);
      window.removeEventListener("storage", handleStorage);
    };
  }, []);

  const handleToggle = () => {
    const next = !enabled;
    setEnabled(next);
    writeStoredBluetoothKeepAwake(next);
    onChange?.(next);
  };

  return (
    <div className={cn("flex items-start justify-between gap-4", className)}>
      <div className="space-y-1">
        <label htmlFor={id} className="block text-sm font-medium text-card-foreground">
          Bluetooth headphone keep-awake
        </label>
        <p id={`${id}-description`} className="text-sm text-muted-foreground">
          Maintain a silent Web Audio stream during Active Review to prevent Bluetooth headphones
          from clipping the start of short audio and TTS clips. Releases automatically when leaving
          study.
        </p>
      </div>

      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={enabled}
        aria-describedby={`${id}-description`}
        data-testid="bluetooth-keep-awake-switch"
        onClick={handleToggle}
        className="inline-flex min-h-11 min-w-12 shrink-0 cursor-pointer items-center justify-center rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <span className="sr-only">
          {enabled
            ? "Disable Bluetooth headphone keep-awake"
            : "Enable Bluetooth headphone keep-awake"}
        </span>
        <span
          aria-hidden="true"
          className={cn(
            "relative inline-flex h-7 w-12 items-center rounded-full border-2 border-transparent transition-colors",
            enabled ? "bg-primary" : "bg-input",
          )}
        >
          <span
            className={cn(
              "pointer-events-none inline-block h-5 w-5 rounded-full bg-background shadow-xs transition-transform",
              enabled ? "translate-x-5" : "translate-x-0.5",
            )}
          />
        </span>
      </button>
    </div>
  );
}
