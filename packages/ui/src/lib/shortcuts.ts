export type ShortcutScope = "global" | "decks_and_browser" | "active_review" | "note_editor";

export interface ShortcutScopeMeta {
  readonly scope: ShortcutScope;
  readonly label: string;
  readonly description: string;
}

export const SHORTCUT_SCOPES: readonly ShortcutScopeMeta[] = [
  {
    scope: "global",
    label: "Global",
    description: "Available anywhere in OpenStudy, including when focused inside a Card.",
  },
  {
    scope: "decks_and_browser",
    label: "Decks & Browser",
    description: "Navigate lists, focus search, select rows, and add Notes.",
  },
  {
    scope: "active_review",
    label: "Active Review",
    description: "Anki-aligned keyboard study controls, ratings, audio, hints, and scheduling.",
  },
  {
    scope: "note_editor",
    label: "Note Editor",
    description: "Fast editing actions inside Rich Text, Cloze, and Raw HTML fields.",
  },
] as const;

export type ShortcutId =
  // Global
  | "global.command_palette"
  | "global.cheat_sheet"
  | "global.nav_decks"
  | "global.nav_browser"
  | "global.nav_stats"
  | "global.nav_sync"
  | "global.nav_trash"
  | "global.escape"
  // Decks & Browser
  | "list.add_note"
  | "list.focus_search"
  | "list.move_down"
  | "list.move_up"
  | "list.toggle_select"
  | "list.open"
  // Active Review
  | "review.show_or_good"
  | "review.rate_again"
  | "review.rate_hard"
  | "review.rate_good"
  | "review.rate_easy"
  | "review.replay_audio"
  | "review.play_pause_audio"
  | "review.reveal_hint"
  | "review.toggle_io_masks"
  | "review.edit_note"
  | "review.card_info"
  | "review.undo"
  | "review.bury_card"
  | "review.bury_note"
  | "review.suspend_card"
  | "review.suspend_note"
  | "review.set_due_date"
  | "review.reset_card"
  | "review.trash_note"
  // Note Editor
  | "editor.save"
  | "editor.next_cloze"
  | "editor.same_cloze"
  | "editor.toggle_raw_html";

export interface ShortcutKeyCombo {
  /** Normalized `KeyboardEvent.key` value (e.g. `"k"`, `"?"`, `"Enter"`, `" "`, `"ArrowDown"`). */
  readonly key: string;
  /** Optional physical `KeyboardEvent.code` fallback (handles macOS Option/Alt dead keys). */
  readonly code?: string;
  /** Matches `Cmd` on macOS and `Ctrl` on non-macOS (`metaKey || ctrlKey`). */
  readonly mod?: boolean;
  readonly shift?: boolean;
  readonly alt?: boolean;
}

export interface ShortcutBinding {
  /** 1-element for single-step bindings, 2-element for chords (e.g. `g d`). */
  readonly sequence: readonly ShortcutKeyCombo[];
}

export interface ShortcutDefinition {
  readonly id: ShortcutId;
  readonly scope: ShortcutScope;
  readonly label: string;
  readonly description: string;
  readonly bindings: readonly ShortcutBinding[];
  /** Allow this binding while focus is inside a text input / textarea / contenteditable. */
  readonly allowInEditable?: boolean;
  /** Allow this binding while a modal dialog / drawer is open. */
  readonly allowInDialog?: boolean;
  /** Allow this binding when focus is on a native button / link / menuitem. */
  readonly allowOnInteractive?: boolean;
}

const SCOPE_PRIORITY: Readonly<Record<ShortcutScope, number>> = {
  note_editor: 40,
  active_review: 30,
  decks_and_browser: 20,
  global: 10,
};

function single(combo: ShortcutKeyCombo): ShortcutBinding {
  return { sequence: [combo] };
}

function chord(first: ShortcutKeyCombo, second: ShortcutKeyCombo): ShortcutBinding {
  return { sequence: [first, second] };
}

export const SHORTCUT_DEFINITIONS: readonly ShortcutDefinition[] = [
  // Global
  {
    id: "global.command_palette",
    scope: "global",
    label: "Command Palette",
    description: "Jump to Decks, routes, theme switching, and contextual study actions",
    bindings: [single({ key: "k", code: "KeyK", mod: true })],
    allowInEditable: true,
    allowInDialog: true,
    allowOnInteractive: true,
  },
  {
    id: "global.cheat_sheet",
    scope: "global",
    label: "Keyboard shortcuts",
    description: "Open or close the keyboard shortcut cheat sheet",
    bindings: [single({ key: "?" })],
    allowInDialog: false,
    allowOnInteractive: true,
  },
  {
    id: "global.nav_decks",
    scope: "global",
    label: "Go to Decks",
    description: "Navigate to the Decks home screen",
    bindings: [chord({ key: "g", code: "KeyG" }, { key: "d", code: "KeyD" })],
    allowOnInteractive: true,
  },
  {
    id: "global.nav_browser",
    scope: "global",
    label: "Go to Browser",
    description: "Navigate to the Cards & Notes Browser",
    bindings: [chord({ key: "g", code: "KeyG" }, { key: "b", code: "KeyB" })],
    allowOnInteractive: true,
  },
  {
    id: "global.nav_stats",
    scope: "global",
    label: "Go to Stats",
    description: "Navigate to study statistics",
    bindings: [chord({ key: "g", code: "KeyG" }, { key: "s", code: "KeyS" })],
    allowOnInteractive: true,
  },
  {
    id: "global.nav_sync",
    scope: "global",
    label: "Go to Sync Hub",
    description: "Navigate to the Sync Hub",
    bindings: [chord({ key: "g", code: "KeyG" }, { key: "y", code: "KeyY" })],
    allowOnInteractive: true,
  },
  {
    id: "global.nav_trash",
    scope: "global",
    label: "Go to Trash",
    description: "Navigate to Trash",
    bindings: [chord({ key: "g", code: "KeyG" }, { key: "t", code: "KeyT" })],
    allowOnInteractive: true,
  },
  {
    id: "global.escape",
    scope: "global",
    label: "Close / clear",
    description: "Close active dialog, menu, or clear selection",
    bindings: [single({ key: "Escape", code: "Escape" })],
    allowInEditable: true,
    allowInDialog: true,
    allowOnInteractive: true,
  },

  // Decks & Browser
  {
    id: "list.add_note",
    scope: "decks_and_browser",
    label: "Add Note",
    description: "Open the Add Note composer",
    bindings: [single({ key: "a", code: "KeyA" })],
    allowOnInteractive: true,
  },
  {
    id: "list.focus_search",
    scope: "decks_and_browser",
    label: "Focus search",
    description: "Move focus to the Decks or Browser search input",
    bindings: [single({ key: "/" })],
    allowOnInteractive: true,
  },
  {
    id: "list.move_down",
    scope: "decks_and_browser",
    label: "Next row",
    description: "Move row focus down",
    bindings: [single({ key: "j", code: "KeyJ" }), single({ key: "ArrowDown", code: "ArrowDown" })],
    allowOnInteractive: true,
  },
  {
    id: "list.move_up",
    scope: "decks_and_browser",
    label: "Previous row",
    description: "Move row focus up",
    bindings: [single({ key: "k", code: "KeyK" }), single({ key: "ArrowUp", code: "ArrowUp" })],
    allowOnInteractive: true,
  },
  {
    id: "list.toggle_select",
    scope: "decks_and_browser",
    label: "Toggle row selection",
    description: "Select or deselect the focused row",
    bindings: [single({ key: "x", code: "KeyX" })],
    allowOnInteractive: true,
  },
  {
    id: "list.open",
    scope: "decks_and_browser",
    label: "Open",
    description: "Study the focused Deck or inspect the focused Browser row",
    bindings: [single({ key: "Enter", code: "Enter" })],
    allowOnInteractive: false,
  },

  // Active Review
  {
    id: "review.show_or_good",
    scope: "active_review",
    label: "Show Answer / Rate Good",
    description: "Reveal the back of the Card, or rate Good once revealed",
    bindings: [single({ key: " ", code: "Space" }), single({ key: "Enter", code: "Enter" })],
    allowOnInteractive: false,
  },
  {
    id: "review.rate_again",
    scope: "active_review",
    label: "Rate Again",
    description: "Rate the revealed Card as Again",
    bindings: [single({ key: "1" })],
    allowOnInteractive: true,
  },
  {
    id: "review.rate_hard",
    scope: "active_review",
    label: "Rate Hard",
    description: "Rate the revealed Card as Hard",
    bindings: [single({ key: "2" })],
    allowOnInteractive: true,
  },
  {
    id: "review.rate_good",
    scope: "active_review",
    label: "Rate Good",
    description: "Rate the revealed Card as Good",
    bindings: [single({ key: "3" })],
    allowOnInteractive: true,
  },
  {
    id: "review.rate_easy",
    scope: "active_review",
    label: "Rate Easy",
    description: "Rate the revealed Card as Easy",
    bindings: [single({ key: "4" })],
    allowOnInteractive: true,
  },
  {
    id: "review.replay_audio",
    scope: "active_review",
    label: "Replay audio / TTS",
    description: "Replay audio and text-to-speech cues on the active Card face",
    bindings: [single({ key: "r", code: "KeyR" })],
    allowOnInteractive: true,
  },
  {
    id: "review.play_pause_audio",
    scope: "active_review",
    label: "Play / Pause audio / TTS",
    description: "Toggle audio and text-to-speech playback",
    bindings: [single({ key: "p", code: "KeyP" })],
    allowOnInteractive: true,
  },
  {
    id: "review.reveal_hint",
    scope: "active_review",
    label: "Reveal next hint",
    description: "Reveal the next hidden hint: field on the active Card",
    bindings: [single({ key: "h", code: "KeyH" })],
    allowOnInteractive: true,
  },
  {
    id: "review.toggle_io_masks",
    scope: "active_review",
    label: "Toggle Image Occlusion masks",
    description: "Show or hide Image Occlusion masks on the revealed Card back",
    bindings: [single({ key: "g", code: "KeyG" })],
    allowOnInteractive: true,
  },
  {
    id: "review.edit_note",
    scope: "active_review",
    label: "Edit Note",
    description: "Open the Edit Note drawer without leaving Active Review",
    bindings: [single({ key: "e", code: "KeyE" })],
    allowOnInteractive: true,
  },
  {
    id: "review.card_info",
    scope: "active_review",
    label: "Card Info",
    description: "Open or close Card Info and Review history",
    bindings: [single({ key: "i", code: "KeyI" })],
    allowOnInteractive: true,
  },
  {
    id: "review.undo",
    scope: "active_review",
    label: "Undo",
    description: "Undo the most recent study rating or Card action",
    bindings: [single({ key: "z", code: "KeyZ", mod: true })],
    allowOnInteractive: true,
  },
  {
    id: "review.bury_card",
    scope: "active_review",
    label: "Bury Card",
    description: "Bury this Card until the next Study Day",
    bindings: [single({ key: "-" })],
    allowOnInteractive: true,
  },
  {
    id: "review.bury_note",
    scope: "active_review",
    label: "Bury Note",
    description: "Bury all Cards belonging to this Note until the next Study Day",
    bindings: [single({ key: "=" })],
    allowOnInteractive: true,
  },
  {
    id: "review.suspend_card",
    scope: "active_review",
    label: "Suspend Card",
    description: "Suspend this Card from study",
    bindings: [single({ key: "@" })],
    allowOnInteractive: true,
  },
  {
    id: "review.suspend_note",
    scope: "active_review",
    label: "Suspend Note",
    description: "Suspend all Cards belonging to this Note",
    bindings: [single({ key: "!" })],
    allowOnInteractive: true,
  },
  {
    id: "review.set_due_date",
    scope: "active_review",
    label: "Set Due Date",
    description: "Open Set Due Date for the active Card",
    bindings: [single({ key: "d", code: "KeyD", mod: true, shift: true })],
    allowOnInteractive: true,
  },
  {
    id: "review.reset_card",
    scope: "active_review",
    label: "Reset / Forget Card",
    description: "Open Reset / Forget for the active Card",
    bindings: [single({ key: "n", code: "KeyN", mod: true, alt: true })],
    allowOnInteractive: true,
  },
  {
    id: "review.trash_note",
    scope: "active_review",
    label: "Move Note to Trash",
    description: "Move the active Note and its Cards to Trash",
    bindings: [single({ key: "Backspace", code: "Backspace", mod: true })],
    allowOnInteractive: true,
  },

  // Note Editor
  {
    id: "editor.save",
    scope: "note_editor",
    label: "Save Note",
    description: "Add or save the Note currently being edited",
    bindings: [single({ key: "Enter", code: "Enter", mod: true })],
    allowInEditable: true,
    allowInDialog: true,
    allowOnInteractive: true,
  },
  {
    id: "editor.next_cloze",
    scope: "note_editor",
    label: "Next Cloze",
    description: "Wrap selection in the next Cloze ordinal (e.g. {{c2::…}})",
    bindings: [single({ key: "c", code: "KeyC", mod: true, shift: true })],
    allowInEditable: true,
    allowInDialog: true,
    allowOnInteractive: true,
  },
  {
    id: "editor.same_cloze",
    scope: "note_editor",
    label: "Same Cloze",
    description: "Wrap selection in the current Cloze ordinal (e.g. {{c1::…}})",
    bindings: [single({ key: "c", code: "KeyC", mod: true, shift: true, alt: true })],
    allowInEditable: true,
    allowInDialog: true,
    allowOnInteractive: true,
  },
  {
    id: "editor.toggle_raw_html",
    scope: "note_editor",
    label: "Toggle Raw HTML",
    description: "Switch the active rich-text field between WYSIWYG and Raw HTML",
    bindings: [single({ key: "h", code: "KeyH", mod: true, shift: true })],
    allowInEditable: true,
    allowInDialog: true,
    allowOnInteractive: true,
  },
];

const DEFINITION_MAP: ReadonlyMap<ShortcutId, ShortcutDefinition> = new Map(
  SHORTCUT_DEFINITIONS.map((def) => [def.id, def]),
);

export function getShortcutDefinition(id: ShortcutId): ShortcutDefinition {
  const def = DEFINITION_MAP.get(id);
  if (!def) {
    throw new Error(`Unknown shortcut definition: ${id}`);
  }
  return def;
}

export function getShortcutDefinitionsByScope(): Readonly<
  Record<ShortcutScope, readonly ShortcutDefinition[]>
> {
  const grouped: Record<ShortcutScope, ShortcutDefinition[]> = {
    global: [],
    decks_and_browser: [],
    active_review: [],
    note_editor: [],
  };
  for (const def of SHORTCUT_DEFINITIONS) {
    grouped[def.scope].push(def);
  }
  return grouped;
}

export interface NavigatorPlatformLike {
  readonly platform?: string;
  readonly userAgent?: string;
  readonly userAgentData?: { readonly platform?: string };
}

export function detectMacPlatform(nav?: NavigatorPlatformLike | null): boolean {
  const target: NavigatorPlatformLike | null =
    nav ?? (typeof navigator !== "undefined" ? (navigator as NavigatorPlatformLike) : null);
  if (!target) {
    return false;
  }
  const platform = target.userAgentData?.platform || target.platform || target.userAgent || "";
  return /mac|iphone|ipad|ipod/i.test(platform);
}

function formatKeyCap(key: string, isMac: boolean): string {
  switch (key) {
    case " ":
      return "Space";
    case "Enter":
      return isMac ? "↵" : "Enter";
    case "Backspace":
      return isMac ? "⌫" : "Backspace";
    case "Escape":
      return "Esc";
    case "ArrowDown":
      return "↓";
    case "ArrowUp":
      return "↑";
    case "ArrowLeft":
      return "←";
    case "ArrowRight":
      return "→";
    default:
      return key.length === 1 && /^[a-z]$/.test(key) ? key.toUpperCase() : key;
  }
}

export function formatShortcutComboTokens(
  combo: ShortcutKeyCombo,
  isMac: boolean,
): readonly string[] {
  const tokens: string[] = [];
  if (combo.mod) {
    tokens.push(isMac ? "⌘" : "Ctrl");
  }
  if (combo.shift) {
    tokens.push(isMac ? "⇧" : "Shift");
  }
  if (combo.alt) {
    tokens.push(isMac ? "⌥" : "Alt");
  }
  tokens.push(formatKeyCap(combo.key, isMac));
  return tokens;
}

/**
 * Formats a binding into sequence steps of keycap tokens.
 * Single combo example (Mac): `[["⌘", "⇧", "D"]]`.
 * Chord example: `[["G"], ["B"]]`.
 */
export function formatShortcutBinding(
  binding: ShortcutBinding,
  isMac: boolean,
): readonly (readonly string[])[] {
  return binding.sequence.map((step) => formatShortcutComboTokens(step, isMac));
}

export function formatShortcutLabel(binding: ShortcutBinding, isMac: boolean): string {
  const steps = formatShortcutBinding(binding, isMac).map((tokens) =>
    isMac ? tokens.join("") : tokens.join("+"),
  );
  return steps.length > 1 ? steps.join(" then ") : (steps[0] ?? "");
}

export function formatPrimaryShortcutLabel(id: ShortcutId, isMac: boolean): string {
  const firstBinding = getShortcutDefinition(id).bindings[0];
  return firstBinding ? formatShortcutLabel(firstBinding, isMac) : "";
}

export interface ShortcutKeyEventLike {
  readonly key: string;
  readonly code?: string;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
  readonly shiftKey?: boolean;
  readonly altKey?: boolean;
  readonly defaultPrevented?: boolean;
  readonly repeat?: boolean;
}

const PRINTABLE_SHIFTED_SYMBOLS = new Set([
  "?",
  "!",
  "@",
  "#",
  "$",
  "%",
  "^",
  "&",
  "*",
  "(",
  ")",
  "_",
  "+",
  "{",
  "}",
  "|",
  ":",
  '"',
  "<",
  ">",
  "~",
]);

export function matchShortcutCombo(event: ShortcutKeyEventLike, combo: ShortcutKeyCombo): boolean {
  const modPressed = Boolean(event.metaKey || event.ctrlKey);
  const altPressed = Boolean(event.altKey);
  const shiftPressed = Boolean(event.shiftKey);

  if (Boolean(combo.mod) !== modPressed) {
    return false;
  }
  if (Boolean(combo.alt) !== altPressed) {
    return false;
  }

  // Shifted symbol literals (e.g. `?`, `@`, `!`) naturally report `shiftKey: true` on US layouts.
  if (combo.shift !== undefined) {
    if (Boolean(combo.shift) !== shiftPressed) {
      return false;
    }
  } else if (combo.mod || combo.alt) {
    // Modified shortcuts without explicit `shift: true` must not match when Shift is held.
    if (shiftPressed) {
      return false;
    }
  } else if (!PRINTABLE_SHIFTED_SYMBOLS.has(combo.key)) {
    // Plain non-letter non-symbol keys (like Space, Enter, ArrowDown, 1-4, -, =, /) ignore Shift only for letters.
    const isLetter = combo.key.length === 1 && /^[a-z]$/i.test(combo.key);
    if (!isLetter && shiftPressed) {
      return false;
    }
  }

  if (combo.key.length === 1 && /^[a-z]$/i.test(combo.key)) {
    if (event.key.toLowerCase() === combo.key.toLowerCase()) {
      return true;
    }
    // macOS Option/Alt combos (e.g. Cmd+Alt+N, Cmd+Shift+Alt+C) often emit dead/diacritic `event.key`;
    // fall back to physical `event.code` when modifiers are held.
    if ((combo.alt || combo.mod) && combo.code && event.code === combo.code) {
      return true;
    }
    return false;
  }

  if (event.key === combo.key) {
    return true;
  }
  if (combo.code && event.code === combo.code && !PRINTABLE_SHIFTED_SYMBOLS.has(combo.key)) {
    return true;
  }
  return false;
}

export function matchShortcutById(event: ShortcutKeyEventLike, id: ShortcutId): boolean {
  const def = getShortcutDefinition(id);
  return def.bindings.some((binding) => {
    const first = binding.sequence[0];
    return binding.sequence.length === 1 && first !== undefined && matchShortcutCombo(event, first);
  });
}

const NON_TEXT_INPUT_TYPES = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "hidden",
  "image",
  "radio",
  "range",
  "reset",
  "submit",
]);

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof HTMLElement === "undefined" || !(target instanceof HTMLElement)) {
    return false;
  }
  if (
    target.isContentEditable ||
    target.closest('[contenteditable="true"], [contenteditable=""]')
  ) {
    return true;
  }
  const tag = target.tagName;
  if (tag === "TEXTAREA" || tag === "SELECT") {
    return true;
  }
  if (tag === "INPUT") {
    const inputType = (target as HTMLInputElement).type?.toLowerCase() ?? "text";
    return !NON_TEXT_INPUT_TYPES.has(inputType);
  }
  return false;
}

export function isInteractiveControlTarget(target: EventTarget | null): boolean {
  if (!target || typeof HTMLElement === "undefined" || !(target instanceof HTMLElement)) {
    return false;
  }
  return Boolean(
    target.closest(
      'button, a[href], [role="button"], [role="menuitem"], [role="option"], [role="tab"], summary',
    ),
  );
}

export type ShortcutHandler = (event: ShortcutKeyEventLike) => boolean | undefined;

export interface ShortcutRegistrationOptions {
  readonly priority?: number;
  readonly enabled?: boolean;
  /** Override `allowInDialog` for a specific handler (e.g. closing CardInfoDialog with `I`). */
  readonly allowInDialog?: boolean;
}

export interface ShortcutDispatchContext {
  readonly isEditable?: boolean;
  readonly isDialogOpen?: boolean;
  readonly isAlertDialogOpen?: boolean;
  readonly isInteractiveControl?: boolean;
  readonly fromIframe?: boolean;
}

export interface ShortcutDispatchResult {
  readonly handled: boolean;
  readonly matchedId: ShortcutId | null;
  readonly pendingChord: boolean;
  readonly shouldPreventDefault: boolean;
}

interface RegisteredHandler {
  readonly token: number;
  readonly id: ShortcutId;
  readonly definition: ShortcutDefinition;
  readonly handler: ShortcutHandler;
  readonly priority: number;
  readonly enabled: boolean;
  readonly allowInDialog: boolean;
}

export interface ShortcutManager {
  register(
    id: ShortcutId,
    handler: ShortcutHandler,
    options?: ShortcutRegistrationOptions,
  ): () => void;
  dispatch(event: ShortcutKeyEventLike, context?: ShortcutDispatchContext): ShortcutDispatchResult;
  resetChord(): void;
  getPendingChordKey(): string | null;
}

export interface CreateShortcutManagerOptions {
  readonly chordTimeoutMs?: number;
  readonly now?: () => number;
}

export function createShortcutManager(options: CreateShortcutManagerOptions = {}): ShortcutManager {
  const chordTimeoutMs = options.chordTimeoutMs ?? 1_000;
  const now = options.now ?? (() => Date.now());

  let nextToken = 1;
  const entries: RegisteredHandler[] = [];
  let pendingChord: { readonly key: string; readonly expiresAt: number } | null = null;

  function resetChord(): void {
    pendingChord = null;
  }

  function getPendingChordKey(): string | null {
    if (!pendingChord) {
      return null;
    }
    if (now() > pendingChord.expiresAt) {
      pendingChord = null;
      return null;
    }
    return pendingChord.key;
  }

  function register(
    id: ShortcutId,
    handler: ShortcutHandler,
    regOptions: ShortcutRegistrationOptions = {},
  ): () => void {
    const definition = getShortcutDefinition(id);
    const token = nextToken++;
    const entry: RegisteredHandler = {
      token,
      id,
      definition,
      handler,
      priority: regOptions.priority ?? SCOPE_PRIORITY[definition.scope],
      enabled: regOptions.enabled ?? true,
      allowInDialog: regOptions.allowInDialog ?? Boolean(definition.allowInDialog),
    };
    entries.push(entry);
    // Higher priority first; newer registrations win ties (LIFO for stacked dialogs/scopes)
    entries.sort((a, b) => b.priority - a.priority || b.token - a.token);

    return () => {
      const idx = entries.findIndex((item) => item.token === token);
      if (idx !== -1) {
        entries.splice(idx, 1);
      }
    };
  }

  function isEntryAllowed(entry: RegisteredHandler, context: ShortcutDispatchContext): boolean {
    if (!entry.enabled) {
      return false;
    }
    if (context.isEditable && !entry.definition.allowInEditable) {
      return false;
    }
    if (context.isAlertDialogOpen && entry.id !== "global.escape") {
      return false;
    }
    if (context.isDialogOpen && !entry.allowInDialog) {
      return false;
    }
    if (context.isInteractiveControl && entry.definition.allowOnInteractive === false) {
      return false;
    }
    return true;
  }

  function dispatch(
    event: ShortcutKeyEventLike,
    context: ShortcutDispatchContext = {},
  ): ShortcutDispatchResult {
    if (event.defaultPrevented) {
      return { handled: false, matchedId: null, pendingChord: false, shouldPreventDefault: false };
    }

    const activeChordKey = getPendingChordKey();

    // 1. If a chord prefix is pending (e.g. `g`), check matching 2-step bindings first
    if (activeChordKey !== null) {
      // Clear pending chord regardless of whether step 2 matches
      pendingChord = null;

      if (!context.isEditable && !context.isDialogOpen && !context.isAlertDialogOpen) {
        for (const entry of entries) {
          if (!isEntryAllowed(entry, context)) {
            continue;
          }
          const matchesSecondStep = entry.definition.bindings.some((binding) => {
            const first = binding.sequence[0];
            const second = binding.sequence[1];
            return (
              binding.sequence.length === 2 &&
              first !== undefined &&
              second !== undefined &&
              first.key.toLowerCase() === activeChordKey &&
              matchShortcutCombo(event, second)
            );
          });
          if (!matchesSecondStep) {
            continue;
          }
          const result = entry.handler(event);
          if (result !== false) {
            return {
              handled: true,
              matchedId: entry.id,
              pendingChord: false,
              shouldPreventDefault: true,
            };
          }
        }
      }
    }

    // 2. Check 1-step bindings in priority order
    for (const entry of entries) {
      if (!isEntryAllowed(entry, context)) {
        continue;
      }
      const matchesSingle = entry.definition.bindings.some((binding) => {
        const first = binding.sequence[0];
        return (
          binding.sequence.length === 1 && first !== undefined && matchShortcutCombo(event, first)
        );
      });
      if (!matchesSingle) {
        continue;
      }
      const result = entry.handler(event);
      if (result !== false) {
        return {
          handled: true,
          matchedId: entry.id,
          pendingChord: false,
          shouldPreventDefault: true,
        };
      }
    }

    // 3. Check if this key starts any registered, currently allowed 2-step chord
    if (!context.isEditable && !context.isDialogOpen && !context.isAlertDialogOpen) {
      for (const entry of entries) {
        if (!isEntryAllowed(entry, context)) {
          continue;
        }
        const matchedPrefix = entry.definition.bindings.find((binding) => {
          const first = binding.sequence[0];
          return (
            binding.sequence.length === 2 && first !== undefined && matchShortcutCombo(event, first)
          );
        });
        const matchedFirstStep = matchedPrefix?.sequence[0];
        if (matchedFirstStep) {
          pendingChord = {
            key: matchedFirstStep.key.toLowerCase(),
            expiresAt: now() + chordTimeoutMs,
          };
          return {
            handled: true,
            matchedId: null,
            pendingChord: true,
            shouldPreventDefault: true,
          };
        }
      }
    }

    return { handled: false, matchedId: null, pendingChord: false, shouldPreventDefault: false };
  }

  return {
    register,
    dispatch,
    resetChord,
    getPendingChordKey,
  };
}
