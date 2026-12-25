import { useCallback, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Button } from "./button";
import { CardStage } from "./card-stage";
import { Modal } from "./modal";
import { ShortcutRegistryProvider, useShortcutBindings } from "./shortcut-provider";

function FocusTrapAndBusyModalInner() {
  const [defaultOpen, setDefaultOpen] = useState(false);
  const [preferredOpen, setPreferredOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [underlyingEscapeCount, setUnderlyingEscapeCount] = useState(0);
  const preferredButtonRef = useRef<HTMLButtonElement | null>(null);

  useShortcutBindings(
    useMemo(
      () => [
        {
          id: "global.escape" as const,
          handler: () => {
            setUnderlyingEscapeCount((count) => count + 1);
            return true;
          },
        },
      ],
      [],
    ),
  );

  const handleStartBusy = useCallback(async () => {
    setBusy(true);
    try {
      await fetch("/__story/modal-busy", { method: "POST" });
    } finally {
      setBusy(false);
    }
  }, []);

  return (
    <div className="space-y-4 p-6">
      <div className="text-sm text-muted-foreground">
        Underlying escape count:{" "}
        <strong data-testid="underlying-escape-count">{underlyingEscapeCount}</strong>
      </div>
      <div className="flex flex-wrap gap-3">
        <Button type="button" onClick={() => setDefaultOpen(true)}>
          Open default modal
        </Button>
        <Button type="button" onClick={() => setPreferredOpen(true)}>
          Open modal with initialFocusRef
        </Button>
      </div>

      <Modal
        open={defaultOpen}
        onClose={() => setDefaultOpen(false)}
        ariaLabel="Default focus modal"
        data-testid="default-focus-modal"
        className="w-full max-w-md space-y-4 rounded-xl border border-border bg-card p-5 text-card-foreground shadow-xl"
      >
        <h2 className="text-base font-semibold">Default focus modal</h2>
        <div className="flex gap-2">
          <Button type="button" variant="outline">
            First action
          </Button>
          <Button type="button" variant="outline" onClick={() => setDefaultOpen(false)}>
            Second action
          </Button>
        </div>
      </Modal>

      <Modal
        open={preferredOpen}
        onClose={() => setPreferredOpen(false)}
        dismissible={!busy}
        initialFocusRef={preferredButtonRef}
        ariaLabel="Preferred focus and busy modal"
        backdropLabel="Close busy modal backdrop"
        data-testid="busy-modal"
        className="w-full max-w-md space-y-4 rounded-xl border border-border bg-card p-5 text-card-foreground shadow-xl"
      >
        <h2 className="text-base font-semibold">Busy guard modal</h2>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" disabled={busy}>
            First button
          </Button>
          <Button
            ref={preferredButtonRef}
            type="button"
            disabled={busy}
            onClick={() => void handleStartBusy()}
          >
            {busy ? "Working..." : "Start busy"}
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => setPreferredOpen(false)}
          >
            Close modal
          </Button>
        </div>
      </Modal>
    </div>
  );
}

export function FocusTrapAndBusyModal() {
  return (
    <ShortcutRegistryProvider isMacOverride={false}>
      <FocusTrapAndBusyModalInner />
    </ShortcutRegistryProvider>
  );
}

export function StackedDialogAndAlertDialog() {
  const [outerOpen, setOuterOpen] = useState(false);
  const [innerMode, setInnerMode] = useState<null | "auto" | "explicit" | "disconnect">(null);
  const [showDisconnectTrigger, setShowDisconnectTrigger] = useState(true);
  const explicitReturnRef = useRef<HTMLButtonElement | null>(null);

  return (
    <div className="p-6">
      <Button
        type="button"
        onClick={() => {
          setShowDisconnectTrigger(true);
          setOuterOpen(true);
        }}
      >
        Open outer dialog
      </Button>

      <Modal
        open={outerOpen}
        onClose={() => setOuterOpen(false)}
        ariaLabel="Outer dialog"
        backdropLabel="Close outer dialog backdrop"
        data-testid="outer-dialog"
        className="w-full max-w-lg space-y-4 rounded-xl border border-border bg-card p-5 text-card-foreground shadow-xl"
      >
        <h2 className="text-base font-semibold">Outer dialog</h2>
        <div className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" onClick={() => setInnerMode("auto")}>
            Open inner (auto trigger)
          </Button>
          <Button type="button" variant="outline" onClick={() => setInnerMode("explicit")}>
            Open inner (explicit returnFocusRef)
          </Button>
          <Button ref={explicitReturnRef} type="button" variant="outline">
            Custom return target
          </Button>
          {showDisconnectTrigger ? (
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setInnerMode("disconnect");
                setShowDisconnectTrigger(false);
              }}
            >
              Open inner (disconnect trigger)
            </Button>
          ) : null}
          <Button type="button" onClick={() => setOuterOpen(false)}>
            Close outer
          </Button>
        </div>

        <Modal
          open={innerMode !== null}
          role="alertdialog"
          ariaLabelledBy="stacked-alert-title"
          returnFocusRef={innerMode === "explicit" ? explicitReturnRef : undefined}
          onClose={() => setInnerMode(null)}
          backdropLabel="Cancel nested confirmation"
          data-testid="inner-alertdialog"
          className="w-full max-w-sm space-y-4 rounded-xl border border-amber-500/40 bg-card p-5 text-card-foreground shadow-2xl"
        >
          <h3 id="stacked-alert-title" className="text-base font-semibold">
            Confirm nested action
          </h3>
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="outline" onClick={() => setInnerMode(null)}>
              Keep editing
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={() => {
                setInnerMode(null);
                setOuterOpen(false);
              }}
            >
              Confirm and close both
            </Button>
          </div>
        </Modal>
      </Modal>
    </div>
  );
}

export function BackdropSemantics() {
  const [interactiveOpen, setInteractiveOpen] = useState(false);
  const [staticOpen, setStaticOpen] = useState(false);

  return (
    <div className="flex flex-wrap gap-3 p-6">
      <Button type="button" onClick={() => setInteractiveOpen(true)}>
        Open interactive backdrop modal
      </Button>
      <Button type="button" onClick={() => setStaticOpen(true)}>
        Open static backdrop modal
      </Button>

      <Modal
        open={interactiveOpen}
        onClose={() => setInteractiveOpen(false)}
        ariaLabel="Interactive backdrop dialog"
        backdropLabel="Dismiss interactive modal backdrop"
        data-testid="interactive-backdrop-modal"
        className="w-full max-w-sm space-y-3 rounded-xl border border-border bg-card p-5 text-card-foreground shadow-xl"
      >
        <h2 className="text-base font-semibold">Interactive backdrop</h2>
        <div className="flex gap-2">
          <Button type="button" variant="outline">
            Button A
          </Button>
          <Button type="button" variant="outline">
            Button B
          </Button>
        </div>
      </Modal>

      <Modal
        open={staticOpen}
        onClose={() => setStaticOpen(false)}
        closeOnBackdrop={false}
        ariaLabel="Static backdrop dialog"
        data-testid="static-backdrop-modal"
        className="w-full max-w-sm space-y-3 rounded-xl border border-border bg-card p-5 text-card-foreground shadow-xl"
      >
        <h2 className="text-base font-semibold">Static backdrop</h2>
        <Button type="button" onClick={() => setStaticOpen(false)}>
          Done
        </Button>
      </Modal>
    </div>
  );
}

function CardStageIframeModalInner() {
  const [modalOpen, setModalOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [underlyingEscapeCount, setUnderlyingEscapeCount] = useState(0);

  const { dispatchExternalShortcut } = useShortcutBindings(
    useMemo(
      () => [
        {
          id: "global.cheat_sheet" as const,
          handler: () => {
            setModalOpen(true);
            return true;
          },
        },
        {
          id: "global.escape" as const,
          handler: () => {
            setUnderlyingEscapeCount((count) => count + 1);
            return true;
          },
        },
      ],
      [],
    ),
  );

  const handleStartBusy = useCallback(async () => {
    setBusy(true);
    try {
      await fetch("/__story/iframe-modal-busy", { method: "POST" });
    } finally {
      setBusy(false);
    }
  }, []);

  return (
    <div className="space-y-4 p-6">
      <div className="text-sm text-muted-foreground">
        Iframe underlying escape count:{" "}
        <strong data-testid="iframe-underlying-escape-count">{underlyingEscapeCount}</strong>
      </div>
      <CardStage
        cardKey="modal-iframe-card"
        side="front"
        autoFocusFront
        frontHtml='<div id="card-prompt">ATP synthesis prompt</div>'
        css=""
        onShortcut={(event) => {
          dispatchExternalShortcut(event);
        }}
      />

      <Modal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        dismissible={!busy}
        ariaLabel="Iframe coordination modal"
        data-testid="iframe-modal"
        className="w-full max-w-sm space-y-4 rounded-xl border border-border bg-card p-5 text-card-foreground shadow-xl"
      >
        <h2 className="text-base font-semibold">Iframe coordination modal</h2>
        <div className="flex gap-2">
          <Button type="button" disabled={busy} onClick={() => void handleStartBusy()}>
            {busy ? "Saving..." : "Start busy"}
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => setModalOpen(false)}
          >
            Close
          </Button>
        </div>
      </Modal>
    </div>
  );
}

export function CardStageIframeModal({ useProvider = true }: { readonly useProvider?: boolean }) {
  if (!useProvider) {
    return <CardStageIframeModalInner />;
  }
  return (
    <ShortcutRegistryProvider isMacOverride={false}>
      <CardStageIframeModalInner />
    </ShortcutRegistryProvider>
  );
}

export function DeferredRafTopmostGuard() {
  const [siblingAOpen, setSiblingAOpen] = useState(false);
  const [siblingBOpen, setSiblingBOpen] = useState(false);
  const [siblingStealCount, setSiblingStealCount] = useState(0);
  const siblingBOpenRef = useRef(false);

  const [outerAOpen, setOuterAOpen] = useState(false);
  const [nestedBOpen, setNestedBOpen] = useState(false);
  const [nestedStealCount, setNestedStealCount] = useState(0);
  const nestedBOpenRef = useRef(false);
  const outerPreferredRef = useRef<HTMLButtonElement | null>(null);

  const closeSiblingB = useCallback(() => {
    siblingBOpenRef.current = false;
    setSiblingBOpen(false);
  }, []);

  const closeSiblingA = useCallback(() => {
    siblingBOpenRef.current = false;
    setSiblingBOpen(false);
    setSiblingAOpen(false);
  }, []);

  const closeNestedB = useCallback(() => {
    nestedBOpenRef.current = false;
    setNestedBOpen(false);
  }, []);

  const closeOuterA = useCallback(() => {
    nestedBOpenRef.current = false;
    setNestedBOpen(false);
    setOuterAOpen(false);
  }, []);

  return (
    <div className="space-y-4 p-6">
      <div className="space-y-1 text-sm text-muted-foreground">
        <div>
          Sibling focus steal count:{" "}
          <strong data-testid="sibling-focus-steal-count">{siblingStealCount}</strong>
        </div>
        <div>
          Nested focus steal count:{" "}
          <strong data-testid="nested-focus-steal-count">{nestedStealCount}</strong>
        </div>
      </div>

      <div className="flex flex-wrap gap-3">
        <Button
          type="button"
          onClick={() => {
            setSiblingStealCount(0);
            siblingBOpenRef.current = false;
            flushSync(() => setSiblingAOpen(true));
            siblingBOpenRef.current = true;
            flushSync(() => setSiblingBOpen(true));
          }}
        >
          Open sibling A then B before rAF
        </Button>
        <Button
          type="button"
          onClick={() => {
            setNestedStealCount(0);
            nestedBOpenRef.current = false;
            flushSync(() => setOuterAOpen(true));
            nestedBOpenRef.current = true;
            flushSync(() => setNestedBOpen(true));
          }}
        >
          Open outer (initialFocusRef) then nested before rAF
        </Button>
      </div>

      <Modal
        open={siblingAOpen}
        onClose={closeSiblingA}
        ariaLabel="Sibling modal A"
        data-testid="sibling-modal-a"
        className="w-full max-w-md space-y-4 rounded-xl border border-border bg-card p-5 text-card-foreground shadow-xl"
      >
        <h2 className="text-base font-semibold">Sibling modal A</h2>
        <div className="flex gap-2">
          <Button
            type="button"
            variant="outline"
            onFocus={() => {
              if (siblingBOpenRef.current) {
                setSiblingStealCount((count) => count + 1);
              }
            }}
          >
            Sibling A action
          </Button>
          <Button type="button" variant="outline" onClick={closeSiblingA}>
            Close sibling A
          </Button>
        </div>
      </Modal>

      <Modal
        open={siblingBOpen}
        onClose={closeSiblingB}
        ariaLabel="Sibling overlay B"
        data-testid="sibling-modal-b"
        overlayClassName="z-[60]"
        className="w-full max-w-sm space-y-4 rounded-xl border border-amber-500/40 bg-card p-5 text-card-foreground shadow-2xl"
      >
        <h2 className="text-base font-semibold">Sibling overlay B</h2>
        <div className="flex gap-2">
          <Button type="button">Sibling B action</Button>
          <Button type="button" variant="outline" onClick={closeSiblingB}>
            Close sibling B
          </Button>
        </div>
      </Modal>

      <Modal
        open={outerAOpen}
        onClose={closeOuterA}
        initialFocusRef={outerPreferredRef}
        ariaLabel="Outer modal with initialFocusRef"
        data-testid="nested-outer-modal"
        className="w-full max-w-lg space-y-4 rounded-xl border border-border bg-card p-5 text-card-foreground shadow-xl"
      >
        <h2 className="text-base font-semibold">Outer modal with initialFocusRef</h2>
        <div className="flex gap-2">
          <Button
            type="button"
            variant="outline"
            onFocus={() => {
              if (nestedBOpenRef.current) {
                setNestedStealCount((count) => count + 1);
              }
            }}
          >
            Outer first action
          </Button>
          <Button
            ref={outerPreferredRef}
            type="button"
            onFocus={() => {
              if (nestedBOpenRef.current) {
                setNestedStealCount((count) => count + 1);
              }
            }}
          >
            Outer preferred target
          </Button>
          <Button type="button" variant="outline" onClick={closeOuterA}>
            Close outer modal
          </Button>
        </div>

        <Modal
          open={nestedBOpen}
          role="alertdialog"
          onClose={closeNestedB}
          ariaLabel="Nested modal B"
          data-testid="nested-inner-modal"
          className="w-full max-w-sm space-y-4 rounded-xl border border-amber-500/40 bg-card p-5 text-card-foreground shadow-2xl"
        >
          <h3 className="text-base font-semibold">Nested modal B</h3>
          <div className="flex gap-2">
            <Button type="button">Nested B action</Button>
            <Button type="button" variant="outline" onClick={closeNestedB}>
              Close nested B
            </Button>
          </div>
        </Modal>
      </Modal>
    </div>
  );
}
