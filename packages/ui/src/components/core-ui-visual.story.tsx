import {
  DEFAULT_DECK_PRESET_CONFIG,
  DEFAULT_STANDARD_CARD_CSS,
  type DeckPreset,
  type NoteType,
  STANDARD_BUILTIN_NOTE_TYPES,
} from "@openstudy/domain";
import type { CommandPaletteItem } from "../lib/command-palette";
import { ActiveReview, type ActiveReviewCardFront } from "./active-review";
import { AppShell, type AppShellUser } from "./app-shell";
import { Button } from "./button";
import {
  CommandPalette,
  type CommandPaletteDeckTarget,
  type CommandPaletteFilteredDeckTarget,
} from "./command-palette";
import { DeckOverridesDialog, type DeckOverridesTarget } from "./deck-overrides-dialog";
import { EditNoteDrawer } from "./edit-note-drawer";
import { NoteEditor, type NoteEditorDeckOption } from "./note-editor";
import type { NoteEditorUploadedMedia } from "./rich-text-field-editor";
import { ShortcutRegistryProvider } from "./shortcut-provider";
import { ThemeProvider } from "./theme-provider";
import { ThemeSwitcher } from "./theme-switcher";

export function ThemeTokenMatrixVisual() {
  return (
    <ThemeProvider>
      <div className="min-h-screen bg-background p-6 text-foreground">
        <div className="mx-auto max-w-6xl space-y-5">
          <header className="flex items-center justify-between gap-4 border-b border-border pb-4">
            <div>
              <h1 className="text-lg font-semibold tracking-tight">
                Semantic Theme Tokens &amp; Core Controls
              </h1>
              <p className="text-xs text-muted-foreground">
                Foundational Light and Dark surfaces, borders, form inputs, and Button variants.
              </p>
            </div>
            <ThemeSwitcher />
          </header>

          {/* 9 Core Semantic Surfaces */}
          <section aria-label="Semantic surfaces" className="grid grid-cols-3 gap-3">
            <div
              data-testid="token-surface-background"
              className="rounded-lg border border-border bg-background p-3.5 text-foreground"
            >
              <div className="flex items-center justify-between text-xs font-semibold">
                <span>background</span>
                <code className="font-mono text-[11px] text-muted-foreground">text-foreground</code>
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                Base page canvas and primary readable body copy.
              </p>
            </div>

            <div
              data-testid="token-surface-card"
              className="rounded-lg border border-border bg-card p-3.5 text-card-foreground shadow-xs"
            >
              <div className="flex items-center justify-between text-xs font-semibold">
                <span>card</span>
                <code className="font-mono text-[11px] text-muted-foreground">
                  text-card-foreground
                </code>
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                Elevated Deck cards, dialog containers, and panels.
              </p>
            </div>

            <div
              data-testid="token-surface-popover"
              className="rounded-lg border border-border bg-popover p-3.5 text-popover-foreground shadow-md"
            >
              <div className="flex items-center justify-between text-xs font-semibold">
                <span>popover</span>
                <code className="font-mono text-[11px] text-muted-foreground">
                  text-popover-foreground
                </code>
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                Floating menus, autocomplete lists, and tooltips.
              </p>
            </div>

            <div
              data-testid="token-surface-sidebar"
              className="rounded-lg border border-sidebar-border bg-sidebar p-3.5 text-sidebar-foreground"
            >
              <div className="flex items-center justify-between text-xs font-semibold">
                <span>sidebar</span>
                <span className="rounded bg-sidebar-accent px-2 py-0.5 text-[11px] font-medium text-sidebar-accent-foreground">
                  sidebar-accent
                </span>
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                Navigation rail with sidebar-border and active item pill.
              </p>
            </div>

            <div
              data-testid="token-surface-muted"
              className="rounded-lg border border-border bg-muted p-3.5 text-muted-foreground"
            >
              <div className="flex items-center justify-between text-xs font-semibold text-foreground">
                <span>muted</span>
                <code className="font-mono text-[11px] text-muted-foreground">
                  text-muted-foreground
                </code>
              </div>
              <p className="mt-1 text-xs">
                Subtle wells, keycaps, empty states, and secondary metadata.
              </p>
            </div>

            <div
              data-testid="token-surface-secondary"
              className="rounded-lg border border-border bg-secondary p-3.5 text-secondary-foreground"
            >
              <div className="flex items-center justify-between text-xs font-semibold">
                <span>secondary</span>
                <code className="font-mono text-[11px] opacity-80">text-secondary-foreground</code>
              </div>
              <p className="mt-1 text-xs opacity-80">
                Tag pills, count badges, table headers, and inline code chips.
              </p>
            </div>

            <div
              data-testid="token-surface-accent"
              className="rounded-lg border border-border bg-accent p-3.5 text-accent-foreground"
            >
              <div className="flex items-center justify-between text-xs font-semibold">
                <span>accent</span>
                <code className="font-mono text-[11px] opacity-80">text-accent-foreground</code>
              </div>
              <p className="mt-1 text-xs opacity-80">
                Interactive hover states and Command Palette active rows.
              </p>
            </div>

            <div
              data-testid="token-surface-primary"
              className="rounded-lg border border-border bg-primary p-3.5 text-primary-foreground"
            >
              <div className="flex items-center justify-between text-xs font-semibold">
                <span>primary</span>
                <code className="font-mono text-[11px] opacity-85">text-primary-foreground</code>
              </div>
              <p className="mt-1 text-xs opacity-85">
                Primary call-to-action buttons and active formatting toggles.
              </p>
            </div>

            <div className="space-y-2 rounded-lg border border-border bg-card p-3">
              <div
                data-testid="token-surface-destructive"
                className="rounded-md bg-destructive px-3 py-2 text-xs font-semibold text-destructive-foreground"
              >
                destructive / text-destructive-foreground
              </div>
              <div className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-1.5 text-xs font-medium text-destructive-text">
                Alert banner using text-destructive-text
              </div>
            </div>
          </section>

          {/* Borders & Ring Swatches */}
          <section
            aria-label="Borders and ring tokens"
            data-testid="token-borders-strip"
            className="grid grid-cols-4 gap-3 rounded-lg border border-border bg-card p-3.5"
          >
            <div className="rounded-md border-2 border-border bg-background px-3 py-2 text-xs font-medium">
              border-border
            </div>
            <div className="rounded-md border-2 border-sidebar-border bg-sidebar px-3 py-2 text-xs font-medium text-sidebar-foreground">
              border-sidebar-border
            </div>
            <div className="rounded-md border-2 border-input bg-background px-3 py-2 text-xs font-medium">
              border-input
            </div>
            <div className="rounded-md border-2 border-ring bg-background px-3 py-2 text-xs font-medium">
              border-ring
            </div>
          </section>

          {/* Form Inputs */}
          <section
            aria-label="Form inputs"
            data-testid="token-inputs-strip"
            className="grid grid-cols-4 gap-3 rounded-lg border border-border bg-card p-3.5"
          >
            <label className="space-y-1 text-xs font-medium text-foreground">
              <span>Filled input</span>
              <input
                type="text"
                readOnly
                value="Biology::Cell Biology"
                className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground"
              />
            </label>

            <label className="space-y-1 text-xs font-medium text-foreground">
              <span>Placeholder input</span>
              <input
                type="text"
                readOnly
                value=""
                placeholder="Search Cards or Tags…"
                className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground"
              />
            </label>

            <label className="space-y-1 text-xs font-medium text-foreground">
              <span>Select control</span>
              <select
                aria-label="Select Deck Preset"
                defaultValue="default"
                className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground"
              >
                <option value="default">Default Deck Preset (90%)</option>
              </select>
            </label>

            <label className="space-y-1 text-xs font-medium text-muted-foreground">
              <span>Disabled input</span>
              <input
                type="text"
                data-testid="token-input-disabled"
                disabled
                value="Inherited Deck Preset"
                className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground disabled:cursor-not-allowed disabled:opacity-50"
              />
            </label>
          </section>

          {/* Button Variants, Sizes & Disabled States */}
          <section
            aria-label="Button variants and disabled states"
            className="space-y-3 rounded-lg border border-border bg-card p-4"
          >
            <div
              data-testid="token-buttons-enabled"
              className="flex flex-wrap items-center gap-2.5"
            >
              <span className="w-20 text-xs font-semibold text-muted-foreground">Enabled</span>
              <Button variant="default">Primary</Button>
              <Button variant="secondary">Secondary</Button>
              <Button variant="outline">Outline</Button>
              <Button variant="ghost">Ghost</Button>
              <Button variant="destructive">Destructive</Button>
              <span className="mx-1 h-5 w-px bg-border" aria-hidden="true" />
              <Button variant="outline" size="sm">
                Small
              </Button>
              <Button variant="default" size="lg">
                Large Action
              </Button>
            </div>

            <div
              data-testid="token-buttons-disabled"
              className="flex flex-wrap items-center gap-2.5 border-t border-border pt-3"
            >
              <span className="w-20 text-xs font-semibold text-muted-foreground">Disabled</span>
              <Button variant="default" disabled>
                Primary
              </Button>
              <Button variant="secondary" disabled>
                Secondary
              </Button>
              <Button variant="outline" disabled>
                Outline
              </Button>
              <Button variant="ghost" disabled>
                Ghost
              </Button>
              <Button variant="destructive" disabled>
                Destructive
              </Button>
            </div>
          </section>
        </div>
      </div>
    </ThemeProvider>
  );
}

export function FocusRingControlsVisual() {
  return (
    <ThemeProvider>
      <div className="min-h-screen bg-background p-6 text-foreground">
        <div
          data-testid="focus-ring-sentinel"
          tabIndex={-1}
          aria-hidden="true"
          className="sr-only"
        />
        <section
          aria-label="Keyboard focus ring controls"
          data-testid="focus-ring-stage"
          className="mx-auto max-w-3xl space-y-3 rounded-xl border border-border bg-card p-6 text-card-foreground shadow-xs"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold">Keyboard Navigation Focus Rings</h2>
            <span className="font-mono text-xs text-muted-foreground">:focus-visible</span>
          </div>
          <div className="flex flex-wrap items-center gap-4 pt-1">
            <Button data-testid="focus-target-button">Study Now</Button>
            <input
              type="text"
              data-testid="focus-target-input"
              aria-label="Search Collection"
              defaultValue=""
              placeholder="Search Cards or Tags…"
              className="h-11 min-w-60 flex-1 rounded-md border border-input bg-background px-3 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
            <ThemeSwitcher />
          </div>
        </section>
      </div>
    </ThemeProvider>
  );
}

const VISUAL_STUDY_DAY = "2026-01-15";

const VISUAL_SHELL_USER: AppShellUser = {
  id: "user-visual-1",
  name: "Ada Lovelace",
  email: "ada@openstudy.example",
  role: "admin",
};

const PALETTE_CONTEXTUAL_ACTIONS: readonly CommandPaletteItem[] = [
  {
    id: "review.edit-current-note",
    group: "study",
    label: "Edit Current Note",
    subtitle: "Open slide-over Note Editor without resetting session",
    shortcutId: "review.edit_note",
    onSelect: () => {},
  },
  {
    id: "nav.decks-home",
    group: "navigation",
    label: "Decks",
    subtitle: "Go to Decks home",
    shortcutId: "global.nav_decks",
    onSelect: () => {},
  },
  {
    id: "nav.browser-search",
    group: "navigation",
    label: "Browser",
    subtitle: "Search Cards & Notes",
    shortcutId: "global.nav_browser",
    onSelect: () => {},
  },
];

const PALETTE_DECKS: readonly CommandPaletteDeckTarget[] = [
  {
    id: "deck-bio-cell",
    name: "Cell Biology",
    path: "Biology::Cell Biology",
    totalDue: 7,
  },
];

const PALETTE_FILTERED_DECKS: readonly CommandPaletteFilteredDeckTarget[] = [
  {
    id: "fd-midterm",
    name: "Midterm Review",
    reschedule: true,
    remainingCount: 12,
  },
];

export function CommandPaletteOverlayVisual() {
  return (
    <ThemeProvider>
      <ShortcutRegistryProvider isMacOverride={false}>
        <AppShell
          user={VISUAL_SHELL_USER}
          activePath="/app"
          syncCount={2}
          onAddNote={() => {}}
          onSignOut={() => {}}
        >
          <div className="mx-auto max-w-4xl space-y-4 p-6">
            <div className="rounded-xl border border-border bg-card p-5 text-card-foreground shadow-xs">
              <h1 className="text-lg font-semibold">Decks</h1>
              <p className="mt-1 text-sm text-muted-foreground">
                7 Cards due today across Biology::Cell Biology.
              </p>
            </div>
          </div>
          <CommandPalette
            open
            isMac={false}
            themePreference="system"
            contextualActions={PALETTE_CONTEXTUAL_ACTIONS}
            decks={PALETTE_DECKS}
            filteredDecks={PALETTE_FILTERED_DECKS}
            onClose={() => {}}
            onAddNote={() => {}}
            onOpenCheatSheet={() => {}}
            onSelectDeck={() => {}}
            onSelectFilteredDeck={() => {}}
            onSelectTheme={() => {}}
          />
        </AppShell>
      </ShortcutRegistryProvider>
    </ThemeProvider>
  );
}

const VISUAL_PRESETS: readonly DeckPreset[] = [
  {
    id: "preset-default",
    collectionId: "col-visual",
    name: "Default",
    isDefault: true,
    config: { ...DEFAULT_DECK_PRESET_CONFIG, newPerDay: 20, reviewsPerDay: 200 },
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
  },
  {
    id: "preset-med",
    collectionId: "col-visual",
    name: "High Retention Exam",
    isDefault: false,
    config: {
      ...DEFAULT_DECK_PRESET_CONFIG,
      newPerDay: 10,
      reviewsPerDay: 150,
      desiredRetention: 0.9,
    },
    createdAt: 1_700_000_000_001,
    updatedAt: 1_700_000_000_001,
  },
];

const OVERRIDES_DECK_TARGET: DeckOverridesTarget = {
  id: "d-neuro",
  name: "Neurology",
  path: "Medicine::Neurology",
  presetId: "preset-med",
  hasChildren: true,
  overrides: {
    todayDailyLimits: {
      newPerDay: 15,
      reviewsPerDay: 120,
      studyDay: VISUAL_STUDY_DAY,
    },
    desiredRetention: 0.92,
  },
};

export function DeckOverridesDialogVisual() {
  return (
    <ThemeProvider>
      <div className="min-h-screen bg-background p-6 text-foreground">
        <div className="mx-auto max-w-3xl space-y-3">
          <div className="rounded-xl border border-border bg-card p-5 text-card-foreground shadow-xs">
            <h1 className="text-lg font-semibold">Medicine::Neurology</h1>
            <p className="mt-1 text-sm text-muted-foreground">
              15 new · 4 learning · 28 review Cards scheduled for {VISUAL_STUDY_DAY}.
            </p>
          </div>
        </div>
        <DeckOverridesDialog
          open
          deck={OVERRIDES_DECK_TARGET}
          descendantCount={2}
          presets={VISUAL_PRESETS}
          currentStudyDay={VISUAL_STUDY_DAY}
          onClose={() => {}}
          onSave={() => {}}
          onApplyPresetToSubdecks={() => {}}
        />
      </div>
    </ThemeProvider>
  );
}

const VISUAL_NOTE_TYPES: readonly NoteType[] = [
  ...STANDARD_BUILTIN_NOTE_TYPES.map((spec, idx) => ({
    id: `nt-${spec.builtInKind}`,
    collectionId: "col-visual",
    name: spec.name,
    kind: spec.kind,
    builtInKind: spec.builtInKind,
    css: DEFAULT_STANDARD_CARD_CSS,
    fields: spec.fields.map((field, fIdx) => ({
      id: `f-${spec.builtInKind}-${fIdx}`,
      name: field.name,
      kind: field.kind,
      ordinal: fIdx,
      sticky: field.sticky,
      rtl: field.rtl,
      isSortField: field.isSortField,
    })),
    cardTemplates: spec.cardTemplates.map((tpl, tIdx) => ({
      id: `tpl-${spec.builtInKind}-${tIdx}`,
      noteTypeId: `nt-${spec.builtInKind}`,
      name: tpl.name,
      ordinal: tIdx,
      frontTemplate: tpl.frontTemplate,
      backTemplate: tpl.backTemplate,
      deckOverrideId: null,
    })),
    createdAt: 1_700_000_000_000 + idx,
    updatedAt: 1_700_000_000_000 + idx,
  })),
  {
    id: "nt-cloze",
    collectionId: "col-visual",
    name: "Cloze",
    kind: "cloze",
    builtInKind: "cloze",
    css: DEFAULT_STANDARD_CARD_CSS,
    fields: [
      {
        id: "f-cloze-0",
        name: "Text",
        kind: "cloze_text",
        ordinal: 0,
        sticky: false,
        rtl: false,
        isSortField: true,
      },
      {
        id: "f-cloze-1",
        name: "Back Extra",
        kind: "rich_text",
        ordinal: 1,
        sticky: false,
        rtl: false,
        isSortField: false,
      },
    ],
    cardTemplates: [
      {
        id: "tpl-cloze-0",
        noteTypeId: "nt-cloze",
        name: "Cloze",
        ordinal: 0,
        frontTemplate: "{{cloze:Text}}",
        backTemplate: "{{cloze:Text}}<br>\n{{Back Extra}}",
        deckOverrideId: null,
      },
    ],
    createdAt: 1_700_000_000_010,
    updatedAt: 1_700_000_000_010,
  },
];

const VISUAL_EDITOR_DECKS: readonly NoteEditorDeckOption[] = [
  { id: "deck-default", name: "Default", path: "Default" },
  { id: "deck-bio", name: "Cell Biology", path: "Biology::Cell Biology" },
];

const DRAWER_REVIEW_CARD: ActiveReviewCardFront = {
  cardId: "card-bio-c1",
  noteId: "note-bio-1",
  homeDeckPath: "Biology::Cell Biology",
  noteTypeName: "Cloze",
  templateName: "Cloze 1",
  seed: "card-bio-c1:0",
  frontHtml: '<p><span class="cloze">[...]</span> generates ATP via chemiosmosis.</p>',
  css: DEFAULT_STANDARD_CARD_CSS,
  hasTypeIn: false,
  maxAnswerSeconds: 60,
};

export function EditInReviewDrawerVisual() {
  return (
    <ThemeProvider>
      <ShortcutRegistryProvider isMacOverride={false}>
        <div className="relative min-h-screen bg-background text-foreground">
          <ActiveReview
            deckName="Cell Biology"
            deckPath="Biology::Cell Biology"
            studyDay={VISUAL_STUDY_DAY}
            status="active"
            counts={{ newCount: 3, learnCount: 1, dueCount: 5, totalDue: 9 }}
            totalCardsInDeck={24}
            card={DRAWER_REVIEW_CARD}
            reveal={null}
            nextWaitingLearningDueAt={null}
            waitingLearningCount={0}
            undoStack={[{ id: "undo-1", label: "Undo previous rating" }]}
            editNoteOpen
            onExit={() => {}}
            onReveal={() => {}}
            onRate={() => {}}
            onCardAction={() => {}}
            onUndo={() => {}}
            onStudyEarly={() => {}}
            onOpenCardInfo={() => {}}
            onCloseCardInfo={() => {}}
            onEditNote={() => {}}
          />

          <EditNoteDrawer open onClose={() => {}}>
            <NoteEditor
              mode="edit"
              layout="stacked"
              noteTypes={VISUAL_NOTE_TYPES}
              decks={VISUAL_EDITOR_DECKS}
              initialNote={{
                id: "note-bio-1",
                noteTypeId: "nt-cloze",
                deckId: "deck-bio",
                fields: {
                  Text: "<p>{{c1::Mitochondria}} generates {{c2::ATP}} via chemiosmosis.</p>",
                  "Back Extra": "<p>Inner mitochondrial membrane proton gradient.</p>",
                },
                tags: ["biology::cell"],
              }}
              onClose={() => {}}
              onSubmit={async () => ({
                status: "saved",
                noteId: "note-bio-1",
                cardCount: 2,
              })}
            />
          </EditNoteDrawer>
        </div>
      </ShortcutRegistryProvider>
    </ThemeProvider>
  );
}

const CRISTAE_DIAGRAM_SVG = [
  '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="72" viewBox="0 0 200 72">',
  '<rect x="2" y="2" width="196" height="68" rx="10" fill="#0f172a" stroke="#38bdf8" stroke-width="2"/>',
  '<rect x="12" y="10" width="176" height="52" rx="24" fill="#1e293b" stroke="#34d399" stroke-width="2"/>',
  '<path d="M32 36 C44 18, 56 54, 68 36 C80 18, 92 54, 104 36 C116 18, 128 54, 140 36 C152 18, 160 48, 168 36" fill="none" stroke="#34d399" stroke-width="3" stroke-linecap="round"/>',
  '<circle cx="52" cy="26" r="4" fill="#fbbf24"/>',
  '<circle cx="100" cy="46" r="4" fill="#fbbf24"/>',
  '<circle cx="148" cy="26" r="4" fill="#fbbf24"/>',
  "</svg>",
].join("");

const CRISTAE_DIAGRAM_DATA_URL = `data:image/svg+xml;utf8,${encodeURIComponent(CRISTAE_DIAGRAM_SVG)}`;

const FALLBACK_SILENT_WAV_DATA_URL =
  "data:audio/wav;base64,UklGRigAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQQAAAAAAA==";

const POPULATED_CLOZE_TEXT_HTML = [
  '<p>{{c1::Mitochondria}} drive <strong><em>Chemiosmotic coupling</em></strong> via <u>proton-motive force</u> (not <s>passive diffusion</s>) across <code>ATP synthase (F0F1)</code> in H<sub>2</sub>O at 10<sup>7</sup> V/m (<a href="https://openstudy.example/atp">Mitchell model</a>).</p>',
  "<p>{{c2::Oxidative phosphorylation::pathway}} [sound:openstudy-media://audio-atp-pronounce]</p>",
  '<p><img src="openstudy-media://img-cristae-diagram" alt="Cristae membrane diagram"></p>',
].join("");

const POPULATED_BACK_EXTRA_HTML = [
  "<blockquote><p>Proton translocation across the inner membrane stores electrochemical potential.</p></blockquote>",
  "<ul><li><p>Matrix NADH dehydrogenase</p></li><li><p>Intermembrane H<sup>+</sup> reservoir</p></li></ul>",
  "<ol><li><p>Electron transport chain</p></li><li><p>Chemiosmotic rotary synthesis</p></li></ol>",
  "<table><tbody><tr><th><p>Complex</p></th><th><p>Reaction</p></th></tr><tr><td><p><u>Complex IV</u></p></td><td><p><code>O2 -&gt; H2O</code></p></td></tr></tbody></table>",
].join("");

async function noopUploadMedia(file: File): Promise<NoteEditorUploadedMedia> {
  return {
    mediaAssetId: "media-noop",
    uri: "openstudy-media://media-noop",
    url: CRISTAE_DIAGRAM_DATA_URL,
    expiresAt: null,
    mimeType: file.type || "image/png",
    originalFilename: file.name || "diagram.png",
  };
}

export function TipTapNoteEditorVisual({
  populated = false,
  audioDataUrl = FALLBACK_SILENT_WAV_DATA_URL,
}: {
  readonly populated?: boolean;
  readonly audioDataUrl?: string;
}) {
  return (
    <ThemeProvider>
      <div className="min-h-screen bg-background p-6 text-foreground">
        <div className="mx-auto max-w-6xl">
          {populated ? (
            <NoteEditor
              key="populated"
              mode="edit"
              noteTypes={VISUAL_NOTE_TYPES}
              decks={VISUAL_EDITOR_DECKS}
              existingTags={["biology::cell", "biochemistry::atp", "physiology"]}
              initialMediaUrls={{
                "img-cristae-diagram": CRISTAE_DIAGRAM_DATA_URL,
                "audio-atp-pronounce": audioDataUrl,
              }}
              initialMediaMimeTypes={{
                "img-cristae-diagram": "image/svg+xml",
                "audio-atp-pronounce": "audio/wav",
              }}
              initialNote={{
                id: "note-rich-1",
                noteTypeId: "nt-cloze",
                deckId: "deck-bio",
                fields: {
                  Text: POPULATED_CLOZE_TEXT_HTML,
                  "Back Extra": POPULATED_BACK_EXTRA_HTML,
                },
                tags: ["biology::cell", "biochemistry::atp"],
              }}
              onUploadMedia={noopUploadMedia}
              onSubmit={async () => ({
                status: "saved",
                noteId: "note-rich-1",
                cardCount: 2,
              })}
            />
          ) : (
            <NoteEditor
              key="empty"
              mode="create"
              noteTypes={VISUAL_NOTE_TYPES}
              decks={VISUAL_EDITOR_DECKS}
              existingTags={["biology::cell", "biochemistry::atp"]}
              initialNoteTypeId="nt-cloze"
              initialDeckId="deck-bio"
              onUploadMedia={noopUploadMedia}
              onSubmit={async () => ({
                status: "saved",
                noteId: "note-new-1",
                cardCount: 1,
              })}
            />
          )}
        </div>
      </div>
    </ThemeProvider>
  );
}
