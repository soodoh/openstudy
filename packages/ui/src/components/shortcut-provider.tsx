import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { dismissTopmostModalOnEscape, hasOpenModal } from "../lib/focus-trap";
import {
  createShortcutManager,
  detectMacPlatform,
  isEditableTarget,
  isInteractiveControlTarget,
  type ShortcutDispatchContext,
  type ShortcutDispatchResult,
  type ShortcutHandler,
  type ShortcutId,
  type ShortcutKeyEventLike,
  type ShortcutManager,
  type ShortcutRegistrationOptions,
} from "../lib/shortcuts";

export interface ShortcutRegistryContextValue {
  readonly manager: ShortcutManager;
  readonly isMac: boolean;
  readonly dispatchExternalShortcut: (
    event: ShortcutKeyEventLike,
    overrides?: Partial<ShortcutDispatchContext>,
  ) => ShortcutDispatchResult;
}

const ShortcutRegistryContext = createContext<ShortcutRegistryContextValue | null>(null);

function readDomDispatchContext(target: EventTarget | null): ShortcutDispatchContext {
  if (typeof document === "undefined") {
    return {};
  }
  const active = document.activeElement;
  const isEditable = isEditableTarget(target) || isEditableTarget(active);
  const isAlertDialogOpen = Boolean(document.querySelector('[role="alertdialog"]'));
  const isDialogOpen = isAlertDialogOpen || Boolean(document.querySelector('[role="dialog"]'));
  const isInteractiveControl = isInteractiveControlTarget(target);
  return {
    isEditable,
    isDialogOpen,
    isAlertDialogOpen,
    isInteractiveControl,
    fromIframe: false,
  };
}

function consumeExternalModalEscape(event: ShortcutKeyEventLike): ShortcutDispatchResult | null {
  if (event.key === "Escape" && (dismissTopmostModalOnEscape() || hasOpenModal())) {
    return {
      handled: true,
      matchedId: "global.escape",
      pendingChord: false,
      shouldPreventDefault: true,
    };
  }
  return null;
}

export interface ShortcutRegistryProviderProps {
  readonly children: ReactNode;
  /** Optional platform override for deterministic tests / stories. */
  readonly isMacOverride?: boolean;
}

export function ShortcutRegistryProvider({
  children,
  isMacOverride,
}: ShortcutRegistryProviderProps) {
  const manager = useMemo(() => createShortcutManager(), []);
  const [isMac, setIsMac] = useState<boolean>(() => isMacOverride ?? false);

  useEffect(() => {
    if (isMacOverride !== undefined) {
      setIsMac(isMacOverride);
      return;
    }
    setIsMac(detectMacPlatform());
  }, [isMacOverride]);

  const dispatchExternalShortcut = useCallback(
    (
      event: ShortcutKeyEventLike,
      overrides?: Partial<ShortcutDispatchContext>,
    ): ShortcutDispatchResult => {
      const consumedEscape = consumeExternalModalEscape(event);
      if (consumedEscape) {
        return consumedEscape;
      }
      const domCtx = readDomDispatchContext(null);
      return manager.dispatch(event, {
        ...domCtx,
        // External events from inside the opaque card iframe have already filtered editable controls
        isEditable: false,
        fromIframe: true,
        ...overrides,
      });
    },
    [manager],
  );

  // Single centralized host window keydown listener
  useEffect(() => {
    if (typeof window === "undefined") {
      return;
    }
    const handleWindowKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) {
        return;
      }
      const context = readDomDispatchContext(event.target);
      const result = manager.dispatch(event, context);
      if (result.handled && result.shouldPreventDefault) {
        event.preventDefault();
      }
    };

    window.addEventListener("keydown", handleWindowKeyDown);
    return () => {
      window.removeEventListener("keydown", handleWindowKeyDown);
      manager.resetChord();
    };
  }, [manager]);

  const value = useMemo<ShortcutRegistryContextValue>(
    () => ({
      manager,
      isMac,
      dispatchExternalShortcut,
    }),
    [manager, isMac, dispatchExternalShortcut],
  );

  return (
    <ShortcutRegistryContext.Provider value={value}>{children}</ShortcutRegistryContext.Provider>
  );
}

export function useOptionalShortcutRegistry(): ShortcutRegistryContextValue | null {
  return useContext(ShortcutRegistryContext);
}

export function useMacPlatform(): boolean {
  const ctx = useContext(ShortcutRegistryContext);
  const [localIsMac, setLocalIsMac] = useState(false);

  useEffect(() => {
    if (ctx) {
      return;
    }
    setLocalIsMac(detectMacPlatform());
  }, [ctx]);

  return ctx ? ctx.isMac : localIsMac;
}

export interface ShortcutBindingSpec {
  readonly id: ShortcutId;
  readonly handler: ShortcutHandler;
  readonly options?: ShortcutRegistrationOptions;
}

/**
 * Registers declarative shortcuts with the central `ShortcutRegistryProvider`.
 * When mounted outside a provider (e.g. isolated component stories), falls back cleanly
 * to a local `ShortcutManager` so every story remains interactive with zero extra setup.
 */
export function useShortcutBindings(
  bindings: readonly ShortcutBindingSpec[],
  enabled = true,
): {
  readonly dispatchExternalShortcut: (
    event: ShortcutKeyEventLike,
    overrides?: Partial<ShortcutDispatchContext>,
  ) => ShortcutDispatchResult;
} {
  const context = useContext(ShortcutRegistryContext);
  const fallbackManagerRef = useRef<ShortcutManager | null>(null);
  if (!context && !fallbackManagerRef.current) {
    fallbackManagerRef.current = createShortcutManager();
  }
  const activeManager = context ? context.manager : fallbackManagerRef.current;

  const latestBindingsRef = useRef(bindings);
  latestBindingsRef.current = bindings;

  // Register stable delegating wrappers keyed on the binding IDs + options so handler closures stay fresh
  const registrationKey = bindings
    .map(
      (b) =>
        `${b.id}:${b.options?.priority ?? ""}:${b.options?.enabled ?? true}:${b.options?.allowInDialog ?? ""}`,
    )
    .join("|");

  useEffect(() => {
    if (!enabled || !activeManager || registrationKey.length === 0) {
      return;
    }
    const unregisters = latestBindingsRef.current.map((binding, index) =>
      activeManager.register(
        binding.id,
        (event) => latestBindingsRef.current[index]?.handler(event),
        binding.options,
      ),
    );
    return () => {
      for (const unregister of unregisters) {
        unregister();
      }
    };
  }, [activeManager, enabled, registrationKey]);

  // Fallback host window listener ONLY when no ShortcutRegistryProvider is mounted above
  useEffect(() => {
    if (context || !enabled || typeof window === "undefined") {
      return;
    }
    const localManager = fallbackManagerRef.current;
    if (!localManager) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) {
        return;
      }
      const domCtx = readDomDispatchContext(event.target);
      const result = localManager.dispatch(event, domCtx);
      if (result.handled && result.shouldPreventDefault) {
        event.preventDefault();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      localManager.resetChord();
    };
  }, [context, enabled]);

  const dispatchExternalShortcut = useCallback(
    (
      event: ShortcutKeyEventLike,
      overrides?: Partial<ShortcutDispatchContext>,
    ): ShortcutDispatchResult => {
      if (context) {
        return context.dispatchExternalShortcut(event, overrides);
      }
      const consumedEscape = consumeExternalModalEscape(event);
      if (consumedEscape) {
        return consumedEscape;
      }
      const localManager = fallbackManagerRef.current;
      if (!localManager) {
        return {
          handled: false,
          matchedId: null,
          pendingChord: false,
          shouldPreventDefault: false,
        };
      }
      const domCtx = readDomDispatchContext(null);
      return localManager.dispatch(event, {
        ...domCtx,
        isEditable: false,
        fromIframe: true,
        ...overrides,
      });
    },
    [context],
  );

  return { dispatchExternalShortcut };
}
