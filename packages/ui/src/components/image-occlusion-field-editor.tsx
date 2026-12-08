import {
  DEFAULT_IMAGE_OCCLUSION_REVEAL_MODE,
  getImageOcclusionGroups,
  type ImageOcclusionPayload,
  type ImageOcclusionPoint,
  type ImageOcclusionRevealMode,
  type ImageOcclusionShape,
  parseImageOcclusionPayload,
  serializeImageOcclusionPayload,
} from "@openstudy/domain";
import {
  type ChangeEvent,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type WheelEvent,
} from "react";
import {
  createEllipseFromDrag,
  createHistory,
  createPolygonFromPoints,
  createRectFromDrag,
  getShapeBoundingBox,
  groupShapesById,
  type ImageOcclusionHistoryState,
  movePolygonVertex,
  pushHistory,
  type ResizeHandle,
  redoHistory,
  replaceBaseImagePreservingGroups,
  resizeEllipseShape,
  resizeRectShape,
  rotateShape,
  roundUnit,
  translateShape,
  undoHistory,
  ungroupShapesById,
} from "../lib/image-occlusion-editor";
import { classifyUploadableMediaFile } from "../lib/note-editor-helpers";
import { cn } from "../lib/utils";
import { Button } from "./button";
import { TrashIcon, UndoIcon } from "./icons";
import type { NoteEditorFieldProps } from "./note-editor";

type IoEditorTool = "select" | "rect" | "ellipse" | "polygon" | "pan";

type ActivePointerInteraction =
  | {
      readonly kind: "draw";
      readonly shapeKind: "rect" | "ellipse";
      readonly pointerId: number;
      readonly start: ImageOcclusionPoint;
      readonly current: ImageOcclusionPoint;
    }
  | {
      readonly kind: "move";
      readonly pointerId: number;
      readonly startPoint: ImageOcclusionPoint;
      readonly originalShapes: readonly ImageOcclusionShape[];
      readonly movingIds: ReadonlySet<string>;
    }
  | {
      readonly kind: "resize";
      readonly pointerId: number;
      readonly shapeId: string;
      readonly handle: ResizeHandle;
      readonly originalShapes: readonly ImageOcclusionShape[];
    }
  | {
      readonly kind: "vertex";
      readonly pointerId: number;
      readonly shapeId: string;
      readonly vertexIndex: number;
      readonly originalShapes: readonly ImageOcclusionShape[];
    }
  | {
      readonly kind: "rotate";
      readonly pointerId: number;
      readonly shapeId: string;
      readonly center: ImageOcclusionPoint;
      readonly startAngleDeg: number;
      readonly initialRotation: number;
      readonly originalShapes: readonly ImageOcclusionShape[];
    }
  | {
      readonly kind: "pan";
      readonly pointerId: number;
      readonly startClientX: number;
      readonly startClientY: number;
      readonly startPanX: number;
      readonly startPanY: number;
    };

const GROUP_PALETTE = [
  { fill: "rgba(225, 29, 72, 0.42)", stroke: "#e11d48", badgeBg: "#be123c" },
  { fill: "rgba(37, 99, 235, 0.40)", stroke: "#2563eb", badgeBg: "#1d4ed8" },
  { fill: "rgba(217, 119, 6, 0.42)", stroke: "#d97706", badgeBg: "#b45309" },
  { fill: "rgba(5, 150, 105, 0.40)", stroke: "#059669", badgeBg: "#047857" },
  { fill: "rgba(124, 58, 237, 0.40)", stroke: "#7c3aed", badgeBg: "#6d28d9" },
  { fill: "rgba(8, 145, 178, 0.40)", stroke: "#0891b2", badgeBg: "#0e7490" },
] as const;

const RESIZE_HANDLES: readonly {
  readonly id: ResizeHandle;
  readonly cursor: string;
  readonly getPos: (box: { x: number; y: number; width: number; height: number }) => {
    x: number;
    y: number;
  };
}[] = [
  { id: "nw", cursor: "nwse-resize", getPos: (b) => ({ x: b.x, y: b.y }) },
  { id: "n", cursor: "ns-resize", getPos: (b) => ({ x: b.x + b.width / 2, y: b.y }) },
  { id: "ne", cursor: "nesw-resize", getPos: (b) => ({ x: b.x + b.width, y: b.y }) },
  { id: "e", cursor: "ew-resize", getPos: (b) => ({ x: b.x + b.width, y: b.y + b.height / 2 }) },
  { id: "se", cursor: "nwse-resize", getPos: (b) => ({ x: b.x + b.width, y: b.y + b.height }) },
  { id: "s", cursor: "ns-resize", getPos: (b) => ({ x: b.x + b.width / 2, y: b.y + b.height }) },
  { id: "sw", cursor: "nesw-resize", getPos: (b) => ({ x: b.x, y: b.y + b.height }) },
  { id: "w", cursor: "ew-resize", getPos: (b) => ({ x: b.x, y: b.y + b.height / 2 }) },
];

function createUniqueId(prefix: string): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
  }
  return `${prefix}-${Math.random().toString(36).slice(2, 10)}`;
}

function parseValueOrNull(raw: string): ImageOcclusionPayload | null {
  if (!raw.trim()) {
    return null;
  }
  const parsed = parseImageOcclusionPayload(raw);
  return parsed.ok ? parsed.value : null;
}

function measureImageDimensions(
  src: string,
  fallbackFile?: File,
): Promise<{ readonly width: number; readonly height: number }> {
  return new Promise((resolve) => {
    if (typeof Image === "undefined") {
      resolve({ width: 800, height: 600 });
      return;
    }

    let objectUrl: string | null = null;
    if (fallbackFile && typeof URL !== "undefined" && typeof URL.createObjectURL === "function") {
      objectUrl = URL.createObjectURL(fallbackFile);
    }
    const targetSrc = objectUrl ?? src;

    const cleanup = () => {
      if (objectUrl && typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
        URL.revokeObjectURL(objectUrl);
      }
    };

    const img = new Image();
    img.onload = () => {
      const width = img.naturalWidth > 0 ? img.naturalWidth : 800;
      const height = img.naturalHeight > 0 ? img.naturalHeight : 600;
      cleanup();
      resolve({ width, height });
    };
    img.onerror = () => {
      cleanup();
      resolve({ width: 800, height: 600 });
    };
    img.src = targetSrc;
  });
}

function getShapeRotationTransform(
  shape: ImageOcclusionShape,
  w: number,
  h: number,
): string | undefined {
  if (!shape.rotation || shape.rotation === 0) {
    return undefined;
  }
  const box = getShapeBoundingBox(shape);
  return `rotate(${shape.rotation} ${box.cx * w} ${box.cy * h})`;
}

/**
 * Interactive SVG/Canvas Image Occlusion editor plugged into `NoteEditor` via
 * `customFieldEditors={{ image_occlusion: ImageOcclusionFieldEditor }}`.
 */
export function ImageOcclusionFieldEditor({
  value,
  onChange,
  editorId,
  labelId,
  disabled,
  mediaUrls,
  orphanedCards,
  onUploadMedia,
  onRegisterMedia,
}: NoteEditorFieldProps) {
  const [history, setHistory] = useState<ImageOcclusionHistoryState<ImageOcclusionPayload | null>>(
    () => createHistory(parseValueOrNull(value)),
  );
  const [livePayload, setLivePayload] = useState<ImageOcclusionPayload | null>(null);
  const [tool, setTool] = useState<IoEditorTool>("rect");
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [multiSelectMode, setMultiSelectMode] = useState(false);
  const [polygonDraft, setPolygonDraft] = useState<
    readonly { readonly id: string; readonly x: number; readonly y: number }[]
  >([]);
  const [drawPreview, setDrawPreview] = useState<{
    readonly kind: "rect" | "ellipse";
    readonly start: ImageOcclusionPoint;
    readonly current: ImageOcclusionPoint;
  } | null>(null);

  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<{ readonly x: number; readonly y: number }>({ x: 0, y: 0 });
  const [uploading, setUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const interactionRef = useRef<ActivePointerInteraction | null>(null);
  const livePayloadRef = useRef<ImageOcclusionPayload | null>(null);
  const touchPointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchStateRef = useRef<{
    startDist: number;
    startZoom: number;
    startMidX: number;
    startMidY: number;
    startPanX: number;
    startPanY: number;
  } | null>(null);
  const lastEmittedRef = useRef<string>(value);

  const payload = livePayload ?? history.present;
  livePayloadRef.current = livePayload;

  // Sync external value changes (e.g. switching notes or form reset) without clobbering local undo stack
  useEffect(() => {
    if (value === lastEmittedRef.current) {
      return;
    }
    lastEmittedRef.current = value;
    const parsed = parseValueOrNull(value);
    setHistory(createHistory(parsed));
    setLivePayload(null);
    setSelectedIds([]);
    setPolygonDraft([]);
    setDrawPreview(null);
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, [value]);

  const emitPayload = useCallback(
    (next: ImageOcclusionPayload | null) => {
      const serialized = next ? serializeImageOcclusionPayload(next) : "";
      lastEmittedRef.current = serialized;
      onChange(serialized);
    },
    [onChange],
  );

  const commitPayload = useCallback(
    (next: ImageOcclusionPayload) => {
      setLivePayload(null);
      setHistory((prev) => pushHistory(prev, next));
      emitPayload(next);
    },
    [emitPayload],
  );

  const handleUndo = useCallback(() => {
    setHistory((prev) => {
      if (prev.past.length === 0) {
        return prev;
      }
      const next = undoHistory(prev);
      emitPayload(next.present);
      return next;
    });
    setLivePayload(null);
    setPolygonDraft([]);
    setSelectedIds([]);
  }, [emitPayload]);

  const handleRedo = useCallback(() => {
    setHistory((prev) => {
      if (prev.future.length === 0) {
        return prev;
      }
      const next = redoHistory(prev);
      emitPayload(next.present);
      return next;
    });
    setLivePayload(null);
    setPolygonDraft([]);
    setSelectedIds([]);
  }, [emitPayload]);

  const handleUploadImageFile = useCallback(
    async (file: File) => {
      if (disabled || uploading) {
        return;
      }
      setUploadError(null);
      const classified = classifyUploadableMediaFile(file);
      if (!classified.ok || classified.category !== "image") {
        setUploadError(
          classified.ok
            ? "Image Occlusion requires a raster image file (PNG, JPEG, GIF, WebP, AVIF, or BMP)."
            : classified.error,
        );
        return;
      }
      if (!onUploadMedia) {
        setUploadError("Media uploads are not configured in this editor.");
        return;
      }

      setUploading(true);
      try {
        const [uploaded, dims] = await Promise.all([
          onUploadMedia(file),
          measureImageDimensions("", file),
        ]);
        onRegisterMedia?.(uploaded);

        const current = history.present;
        if (current) {
          // Replace base image while preserving all existing shapes & groupIds (Card Scheduling State!)
          commitPayload(
            replaceBaseImagePreservingGroups(current, {
              imageAssetId: uploaded.mediaAssetId,
              naturalWidth: dims.width,
              naturalHeight: dims.height,
            }),
          );
        } else {
          commitPayload({
            imageAssetId: uploaded.mediaAssetId,
            naturalWidth: dims.width,
            naturalHeight: dims.height,
            revealMode: DEFAULT_IMAGE_OCCLUSION_REVEAL_MODE,
            shapes: [],
          });
          setTool("rect");
        }
      } catch (error) {
        setUploadError(error instanceof Error ? error.message : "Could not upload base image.");
      } finally {
        setUploading(false);
      }
    },
    [disabled, uploading, onUploadMedia, onRegisterMedia, history.present, commitPayload],
  );

  const handleFileInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) {
      void handleUploadImageFile(file);
    }
  };

  const handlePaste = (event: ClipboardEvent<HTMLDivElement>) => {
    const items = event.clipboardData?.items;
    if (!items) return;
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      if (item && item.kind === "file" && item.type.startsWith("image/")) {
        const file = item.getAsFile();
        if (file) {
          event.preventDefault();
          void handleUploadImageFile(file);
          return;
        }
      }
    }
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (disabled) return;
    event.preventDefault();
    setDragOver(true);
  };

  const handleDragLeave = () => {
    setDragOver(false);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragOver(false);
    if (disabled) return;
    const file = event.dataTransfer?.files?.[0];
    if (file) {
      void handleUploadImageFile(file);
    }
  };

  const clientToNormalized = useCallback(
    (clientX: number, clientY: number): ImageOcclusionPoint => {
      const svg = svgRef.current;
      if (!svg) {
        return { x: 0, y: 0 };
      }
      const rect = svg.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) {
        return { x: 0, y: 0 };
      }
      return {
        x: roundUnit((clientX - rect.left) / rect.width),
        y: roundUnit((clientY - rect.top) / rect.height),
      };
    },
    [],
  );

  const groups = useMemo(() => (payload ? getImageOcclusionGroups(payload) : []), [payload]);

  const groupIndexById = useMemo(() => {
    const map = new Map<string, number>();
    groups.forEach((group, index) => {
      map.set(group.groupId, index);
    });
    return map;
  }, [groups]);

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const selectedShapes = useMemo(
    () => (payload ? payload.shapes.filter((s) => selectedSet.has(s.id)) : []),
    [payload, selectedSet],
  );
  const singleSelectedShape = selectedShapes.length === 1 ? selectedShapes[0] : null;

  const canGroup = useMemo(() => {
    if (selectedShapes.length < 2) return false;
    const distinctGroups = new Set(selectedShapes.map((s) => s.groupId));
    return distinctGroups.size > 1;
  }, [selectedShapes]);

  const canUngroup = useMemo(() => {
    if (!payload || selectedShapes.length === 0) return false;
    const countsByGroup = new Map<string, number>();
    for (const shape of payload.shapes) {
      countsByGroup.set(shape.groupId, (countsByGroup.get(shape.groupId) ?? 0) + 1);
    }
    return selectedShapes.some((shape) => (countsByGroup.get(shape.groupId) ?? 0) > 1);
  }, [payload, selectedShapes]);

  const handleGroupSelected = useCallback(() => {
    if (!payload || !canGroup) return;
    const nextShapes = groupShapesById(payload.shapes, selectedIds);
    commitPayload({ ...payload, shapes: nextShapes });
  }, [payload, canGroup, selectedIds, commitPayload]);

  const handleUngroupSelected = useCallback(() => {
    if (!payload || !canUngroup) return;
    const nextShapes = ungroupShapesById(payload.shapes, selectedIds, () => createUniqueId("grp"));
    commitPayload({ ...payload, shapes: nextShapes });
  }, [payload, canUngroup, selectedIds, commitPayload]);

  const handleDeleteSelected = useCallback(() => {
    if (!payload || selectedIds.length === 0) return;
    const removeSet = new Set(selectedIds);
    const nextShapes = payload.shapes.filter((s) => !removeSet.has(s.id));
    setSelectedIds([]);
    commitPayload({ ...payload, shapes: nextShapes });
  }, [payload, selectedIds, commitPayload]);

  const handleDeleteGroup = useCallback(
    (groupId: string) => {
      if (!payload) return;
      const nextShapes = payload.shapes.filter((s) => s.groupId !== groupId);
      setSelectedIds((prev) => prev.filter((id) => nextShapes.some((shape) => shape.id === id)));
      commitPayload({ ...payload, shapes: nextShapes });
    },
    [payload, commitPayload],
  );

  const restorableOrphanedGroups = useMemo(() => {
    if (!orphanedCards || orphanedCards.length === 0) {
      return [];
    }
    const seen = new Set<string>();
    return orphanedCards.filter((orphan) => {
      if (!orphan.generationKey || groupIndexById.has(orphan.generationKey)) {
        return false;
      }
      if (seen.has(orphan.generationKey)) {
        return false;
      }
      seen.add(orphan.generationKey);
      return true;
    });
  }, [orphanedCards, groupIndexById]);

  const handleRestoreOrphanedGroupAsNewShape = useCallback(
    (groupId: string) => {
      if (!payload || disabled) {
        return;
      }
      const offset = (payload.shapes.length % 5) * 0.04;
      const newShape: ImageOcclusionShape = {
        id: createUniqueId("shp"),
        groupId,
        kind: "rect",
        x: roundUnit(Math.min(0.62, 0.25 + offset)),
        y: roundUnit(Math.min(0.62, 0.25 + offset)),
        width: 0.24,
        height: 0.2,
      };
      commitPayload({ ...payload, shapes: [...payload.shapes, newShape] });
      setTool("select");
      setSelectedIds([newShape.id]);
    },
    [payload, disabled, commitPayload],
  );

  const handleAssignSelectedShapesToOrphanedGroup = useCallback(
    (groupId: string) => {
      if (!payload || disabled || selectedIds.length === 0) {
        return;
      }
      const idSet = new Set(selectedIds);
      const nextShapes = payload.shapes.map((shape) =>
        idSet.has(shape.id) ? { ...shape, groupId } : shape,
      );
      commitPayload({ ...payload, shapes: nextShapes });
    },
    [payload, disabled, selectedIds, commitPayload],
  );

  const handleRevealModeChange = useCallback(
    (mode: ImageOcclusionRevealMode) => {
      if (!payload || payload.revealMode === mode) return;
      commitPayload({ ...payload, revealMode: mode });
    },
    [payload, commitPayload],
  );

  const handleCommitPolygon = useCallback(() => {
    if (!payload || polygonDraft.length < 3) {
      return;
    }
    const shape = createPolygonFromPoints(polygonDraft, {
      id: createUniqueId("shp"),
      groupId: createUniqueId("grp"),
    });
    if (!shape) return;
    setPolygonDraft([]);
    setSelectedIds([shape.id]);
    commitPayload({
      ...payload,
      shapes: [...payload.shapes, shape],
    });
  }, [payload, polygonDraft, commitPayload]);

  const handleZoomChange = useCallback((nextZoom: number) => {
    const clamped = Math.round(Math.max(1, Math.min(5, nextZoom)) * 100) / 100;
    setZoom(clamped);
    if (clamped <= 1.01) {
      setPan({ x: 0, y: 0 });
    }
  }, []);

  const handleWheel = (event: WheelEvent<HTMLDivElement>) => {
    if (!payload) return;
    if (!event.ctrlKey && !event.metaKey && zoom <= 1.01) {
      return;
    }
    event.preventDefault();
    const factor = event.deltaY < 0 ? 1.15 : 1 / 1.15;
    handleZoomChange(zoom * factor);
  };

  const handleCanvasPointerDown = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (disabled || !payload) return;

    if (event.pointerType === "touch") {
      touchPointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });

      // Two-finger touch pinch-to-zoom & pan on mobile/tablet
      if (touchPointersRef.current.size === 2) {
        const pts = [...touchPointersRef.current.values()];
        const p0 = pts[0];
        const p1 = pts[1];
        if (!p0 || !p1) return;
        pinchStateRef.current = {
          startDist: Math.hypot(p0.x - p1.x, p0.y - p1.y) || 1,
          startZoom: zoom,
          startMidX: (p0.x + p1.x) / 2,
          startMidY: (p0.y + p1.y) / 2,
          startPanX: pan.x,
          startPanY: pan.y,
        };
        interactionRef.current = null;
        setDrawPreview(null);
        return;
      }
    }

    // Pan tool or middle-mouse drag
    if (tool === "pan" || event.button === 1) {
      event.preventDefault();
      interactionRef.current = {
        kind: "pan",
        pointerId: event.pointerId,
        startClientX: event.clientX,
        startClientY: event.clientY,
        startPanX: pan.x,
        startPanY: pan.y,
      };
      event.currentTarget.setPointerCapture?.(event.pointerId);
      return;
    }

    if (event.button !== 0) return;

    const pt = clientToNormalized(event.clientX, event.clientY);

    if (tool === "rect" || tool === "ellipse") {
      event.preventDefault();
      setSelectedIds([]);
      interactionRef.current = {
        kind: "draw",
        shapeKind: tool,
        pointerId: event.pointerId,
        start: pt,
        current: pt,
      };
      setDrawPreview({ kind: tool, start: pt, current: pt });
      event.currentTarget.setPointerCapture?.(event.pointerId);
      return;
    }

    if (tool === "polygon") {
      event.preventDefault();
      // Clicking near the first vertex closes the polygon when >= 3 vertices exist
      if (polygonDraft.length >= 3) {
        const first = polygonDraft[0];
        if (first) {
          const dist = Math.hypot(pt.x - first.x, pt.y - first.y);
          if (dist < 0.03) {
            handleCommitPolygon();
            return;
          }
        }
      }
      setPolygonDraft((prev) => [...prev, { id: createUniqueId("vtx"), x: pt.x, y: pt.y }]);
      return;
    }

    // Select tool clicking empty background clears selection
    if (tool === "select") {
      setSelectedIds([]);
    }
  };

  const handleShapePointerDown = (
    event: ReactPointerEvent<SVGElement>,
    shape: ImageOcclusionShape,
  ) => {
    if (disabled || !payload || tool !== "select" || event.button !== 0) {
      return;
    }
    event.stopPropagation();
    event.preventDefault();

    const isToggleMulti = event.shiftKey || multiSelectMode;
    let nextSelected: string[];
    if (isToggleMulti) {
      if (selectedSet.has(shape.id)) {
        nextSelected = selectedIds.filter((id) => id !== shape.id);
      } else {
        nextSelected = [...selectedIds, shape.id];
      }
      setSelectedIds(nextSelected);
      return;
    }

    nextSelected = selectedSet.has(shape.id) ? selectedIds : [shape.id];
    setSelectedIds(nextSelected);

    const pt = clientToNormalized(event.clientX, event.clientY);
    interactionRef.current = {
      kind: "move",
      pointerId: event.pointerId,
      startPoint: pt,
      originalShapes: payload.shapes,
      movingIds: new Set(nextSelected),
    };
    svgRef.current?.setPointerCapture?.(event.pointerId);
  };

  const handleResizeHandlePointerDown = (
    event: ReactPointerEvent<SVGRectElement>,
    shape: ImageOcclusionShape,
    handle: ResizeHandle,
  ) => {
    if (disabled || !payload || event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    interactionRef.current = {
      kind: "resize",
      pointerId: event.pointerId,
      shapeId: shape.id,
      handle,
      originalShapes: payload.shapes,
    };
    svgRef.current?.setPointerCapture?.(event.pointerId);
  };

  const handleVertexPointerDown = (
    event: ReactPointerEvent<SVGCircleElement>,
    shape: ImageOcclusionShape,
    vertexIndex: number,
  ) => {
    if (disabled || !payload || event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    interactionRef.current = {
      kind: "vertex",
      pointerId: event.pointerId,
      shapeId: shape.id,
      vertexIndex,
      originalShapes: payload.shapes,
    };
    svgRef.current?.setPointerCapture?.(event.pointerId);
  };

  const handleRotateHandlePointerDown = (
    event: ReactPointerEvent<SVGCircleElement>,
    shape: ImageOcclusionShape,
  ) => {
    if (disabled || !payload || event.button !== 0) return;
    event.stopPropagation();
    event.preventDefault();
    const box = getShapeBoundingBox(shape);
    const pt = clientToNormalized(event.clientX, event.clientY);
    const startAngleDeg =
      (Math.atan2((pt.y - box.cy) * payload.naturalHeight, (pt.x - box.cx) * payload.naturalWidth) *
        180) /
      Math.PI;
    interactionRef.current = {
      kind: "rotate",
      pointerId: event.pointerId,
      shapeId: shape.id,
      center: { x: box.cx, y: box.cy },
      startAngleDeg,
      initialRotation: shape.rotation ?? 0,
      originalShapes: payload.shapes,
    };
    svgRef.current?.setPointerCapture?.(event.pointerId);
  };

  const handleCanvasPointerMove = (event: ReactPointerEvent<SVGSVGElement>) => {
    if (touchPointersRef.current.has(event.pointerId)) {
      touchPointersRef.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (touchPointersRef.current.size === 2 && pinchStateRef.current) {
        const pts = [...touchPointersRef.current.values()];
        const p0 = pts[0];
        const p1 = pts[1];
        if (!p0 || !p1) return;
        const dist = Math.hypot(p0.x - p1.x, p0.y - p1.y);
        const midX = (p0.x + p1.x) / 2;
        const midY = (p0.y + p1.y) / 2;
        const pinch = pinchStateRef.current;
        const nextZoom = Math.max(1, Math.min(5, pinch.startZoom * (dist / pinch.startDist)));
        setZoom(Math.round(nextZoom * 100) / 100);
        if (nextZoom <= 1.01) {
          setPan({ x: 0, y: 0 });
        } else {
          setPan({
            x: Math.round(pinch.startPanX + (midX - pinch.startMidX)),
            y: Math.round(pinch.startPanY + (midY - pinch.startMidY)),
          });
        }
        return;
      }
    }

    const active = interactionRef.current;
    if (!active || active.pointerId !== event.pointerId || !payload) {
      return;
    }

    if (active.kind === "pan") {
      setPan({
        x: Math.round(active.startPanX + (event.clientX - active.startClientX)),
        y: Math.round(active.startPanY + (event.clientY - active.startClientY)),
      });
      return;
    }

    const pt = clientToNormalized(event.clientX, event.clientY);

    if (active.kind === "draw") {
      const updated = { ...active, current: pt };
      interactionRef.current = updated;
      setDrawPreview({ kind: active.shapeKind, start: active.start, current: pt });
      return;
    }

    if (active.kind === "move") {
      const dx = pt.x - active.startPoint.x;
      const dy = pt.y - active.startPoint.y;
      const nextShapes = active.originalShapes.map((shape) =>
        active.movingIds.has(shape.id) ? translateShape(shape, dx, dy) : shape,
      );
      setLivePayload({ ...payload, shapes: nextShapes });
      return;
    }

    if (active.kind === "resize") {
      const nextShapes = active.originalShapes.map((shape) => {
        if (shape.id !== active.shapeId) return shape;
        if (shape.kind === "rect") return resizeRectShape(shape, active.handle, pt);
        if (shape.kind === "ellipse") return resizeEllipseShape(shape, active.handle, pt);
        return shape;
      });
      setLivePayload({ ...payload, shapes: nextShapes });
      return;
    }

    if (active.kind === "vertex") {
      const nextShapes = active.originalShapes.map((shape) =>
        shape.id === active.shapeId && shape.kind === "polygon"
          ? movePolygonVertex(shape, active.vertexIndex, pt)
          : shape,
      );
      setLivePayload({ ...payload, shapes: nextShapes });
      return;
    }

    if (active.kind === "rotate") {
      const angleDeg =
        (Math.atan2(
          (pt.y - active.center.y) * payload.naturalHeight,
          (pt.x - active.center.x) * payload.naturalWidth,
        ) *
          180) /
        Math.PI;
      const nextRotation = active.initialRotation + (angleDeg - active.startAngleDeg);
      const nextShapes = active.originalShapes.map((shape) =>
        shape.id === active.shapeId ? rotateShape(shape, nextRotation) : shape,
      );
      setLivePayload({ ...payload, shapes: nextShapes });
    }
  };

  const handleCanvasPointerUp = (event: ReactPointerEvent<SVGSVGElement>) => {
    touchPointersRef.current.delete(event.pointerId);
    if (touchPointersRef.current.size < 2) {
      pinchStateRef.current = null;
    }

    const active = interactionRef.current;
    if (!active || active.pointerId !== event.pointerId) {
      return;
    }
    interactionRef.current = null;

    if (active.kind === "draw" && payload) {
      setDrawPreview(null);
      const ids = {
        id: createUniqueId("shp"),
        groupId: createUniqueId("grp"),
      };
      const created =
        active.shapeKind === "rect"
          ? createRectFromDrag(active.start, active.current, ids)
          : createEllipseFromDrag(active.start, active.current, ids);
      if (created) {
        setSelectedIds([created.id]);
        commitPayload({
          ...payload,
          shapes: [...payload.shapes, created],
        });
      }
      return;
    }

    if (
      (active.kind === "move" ||
        active.kind === "resize" ||
        active.kind === "vertex" ||
        active.kind === "rotate") &&
      livePayloadRef.current
    ) {
      commitPayload(livePayloadRef.current);
    }
  };

  const handleContainerKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement | null;
    const isInput =
      target &&
      (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable);
    if (isInput) {
      return;
    }

    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "z") {
      event.preventDefault();
      event.stopPropagation();
      if (event.shiftKey) {
        handleRedo();
      } else {
        handleUndo();
      }
      return;
    }

    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "y") {
      event.preventDefault();
      event.stopPropagation();
      handleRedo();
      return;
    }

    if (event.key === "Escape") {
      if (polygonDraft.length > 0) {
        event.preventDefault();
        event.stopPropagation();
        setPolygonDraft([]);
      } else if (selectedIds.length > 0) {
        event.preventDefault();
        event.stopPropagation();
        setSelectedIds([]);
      }
      return;
    }

    if (event.key === "Delete" || event.key === "Backspace") {
      if (selectedIds.length > 0) {
        event.preventDefault();
        event.stopPropagation();
        handleDeleteSelected();
      }
      return;
    }

    if (!event.metaKey && !event.ctrlKey && !event.altKey) {
      const lower = event.key.toLowerCase();
      if (lower === "v") setTool("select");
      else if (lower === "r") setTool("rect");
      else if (lower === "o") setTool("ellipse");
      else if (lower === "p") setTool("polygon");
      else if (lower === "h") setTool("pan");
    }
  };

  const resolvedImageUrl = payload ? (mediaUrls[payload.imageAssetId] ?? "") : "";
  const w = payload ? Math.max(1, Math.round(payload.naturalWidth)) : 800;
  const h = payload ? Math.max(1, Math.round(payload.naturalHeight)) : 600;
  const handleRadius = Math.max(4, Math.min(w, h) * 0.012);

  return (
    <section
      id={editorId}
      aria-labelledby={labelId}
      tabIndex={-1}
      onPaste={handlePaste}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      onKeyDown={handleContainerKeyDown}
      data-testid="image-occlusion-editor"
      className={cn(
        "space-y-3 rounded-xl border border-input bg-background p-3 outline-none focus-within:ring-2 focus-within:ring-ring/50",
        dragOver && "border-primary bg-primary/5",
      )}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept="image/png,image/jpeg,image/gif,image/webp,image/avif,image/bmp"
        disabled={disabled || uploading}
        onChange={handleFileInputChange}
        data-testid="io-image-file-input"
        className="sr-only"
      />

      {uploadError ? (
        <div
          role="alert"
          className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive-text"
        >
          {uploadError}
        </div>
      ) : null}

      {!payload ? (
        <div
          data-testid="io-empty-dropzone"
          className="flex min-h-[220px] flex-col items-center justify-center gap-3 rounded-lg border-2 border-dashed border-border bg-muted/25 px-4 py-8 text-center"
        >
          <p className="text-sm font-medium text-foreground">
            Upload, drag &amp; drop, or paste a diagram image
          </p>
          <p className="max-w-sm text-xs text-muted-foreground">
            Supports PNG, JPEG, GIF, WebP, AVIF, and BMP. Stored privately in your Collection Media
            Assets.
          </p>
          <Button
            type="button"
            variant="outline"
            disabled={disabled || uploading}
            className="min-h-11"
            onClick={() => fileInputRef.current?.click()}
          >
            {uploading ? "Uploading image..." : "Choose base image"}
          </Button>
        </div>
      ) : (
        <>
          {/* Primary authoring toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border pb-2.5">
            <div
              className="flex flex-wrap items-center gap-1"
              role="toolbar"
              aria-label="Drawing tools"
            >
              {(
                [
                  { id: "select", label: "Select", hint: "V" },
                  { id: "rect", label: "Rect", hint: "R" },
                  { id: "ellipse", label: "Ellipse", hint: "O" },
                  { id: "polygon", label: "Polygon", hint: "P" },
                  { id: "pan", label: "Pan", hint: "H" },
                ] as const
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  disabled={disabled}
                  aria-pressed={tool === item.id}
                  data-testid={`io-tool-${item.id}`}
                  onClick={() => {
                    setTool(item.id);
                    if (item.id !== "polygon") {
                      setPolygonDraft([]);
                    }
                  }}
                  className={cn(
                    "inline-flex min-h-10 items-center gap-1 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    tool === item.id
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border bg-card text-foreground hover:bg-accent",
                  )}
                >
                  <span>{item.label}</span>
                  <kbd className="hidden rounded border border-current/25 px-1 font-mono text-[10px] opacity-75 sm:inline">
                    {item.hint}
                  </kbd>
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-1">
              <button
                type="button"
                disabled={disabled || history.past.length === 0}
                aria-label="Undo canvas edit"
                data-testid="io-undo-button"
                onClick={handleUndo}
                className="inline-flex min-h-10 items-center gap-1 rounded-md border border-border bg-card px-2 py-1 text-xs font-medium text-foreground hover:bg-accent disabled:opacity-40"
              >
                <UndoIcon className="h-3.5 w-3.5" />
                <span>Undo</span>
              </button>
              <button
                type="button"
                disabled={disabled || history.future.length === 0}
                aria-label="Redo canvas edit"
                data-testid="io-redo-button"
                onClick={handleRedo}
                className="inline-flex min-h-10 items-center rounded-md border border-border bg-card px-2 py-1 text-xs font-medium text-foreground hover:bg-accent disabled:opacity-40"
              >
                Redo
              </button>
              <button
                type="button"
                disabled={disabled || uploading}
                data-testid="io-replace-image-button"
                onClick={() => fileInputRef.current?.click()}
                className="inline-flex min-h-10 items-center rounded-md border border-border bg-card px-2.5 py-1 text-xs font-medium text-foreground hover:bg-accent disabled:opacity-40"
              >
                {uploading ? "Replacing..." : "Replace image"}
              </button>
            </div>
          </div>

          {/* Secondary toolbar: Grouping, Reveal Mode, Zoom */}
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={disabled || !canGroup}
                data-testid="io-group-button"
                onClick={handleGroupSelected}
                className="inline-flex min-h-9 items-center rounded-md border border-border bg-card px-2.5 py-1 font-medium text-foreground hover:bg-accent disabled:opacity-40"
              >
                Group
              </button>
              <button
                type="button"
                disabled={disabled || !canUngroup}
                data-testid="io-ungroup-button"
                onClick={handleUngroupSelected}
                className="inline-flex min-h-9 items-center rounded-md border border-border bg-card px-2.5 py-1 font-medium text-foreground hover:bg-accent disabled:opacity-40"
              >
                Ungroup
              </button>
              <button
                type="button"
                disabled={disabled}
                aria-pressed={multiSelectMode}
                data-testid="io-multiselect-toggle"
                onClick={() => {
                  setTool("select");
                  setMultiSelectMode((prev) => !prev);
                }}
                className={cn(
                  "inline-flex min-h-9 items-center rounded-md border px-2.5 py-1 font-medium transition-colors",
                  multiSelectMode
                    ? "border-primary bg-primary/10 text-primary"
                    : "border-border bg-card text-muted-foreground hover:bg-accent hover:text-foreground",
                )}
              >
                Multi-select
              </button>
              <button
                type="button"
                disabled={disabled || selectedIds.length === 0}
                data-testid="io-delete-selected-button"
                onClick={handleDeleteSelected}
                className="inline-flex min-h-9 items-center gap-1 rounded-md border border-destructive/40 bg-destructive/10 px-2.5 py-1 font-medium text-destructive-text hover:bg-destructive/20 disabled:opacity-40"
              >
                <TrashIcon className="h-3.5 w-3.5" />
                <span>Delete</span>
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <fieldset
                aria-label="Reveal mode"
                className="inline-flex rounded-md border border-border bg-muted/40 p-0.5"
              >
                <button
                  type="button"
                  disabled={disabled}
                  aria-pressed={payload.revealMode === "hide-all-guess-one"}
                  data-testid="io-mode-hide-all"
                  onClick={() => handleRevealModeChange("hide-all-guess-one")}
                  className={cn(
                    "rounded px-2 py-1 text-xs font-medium transition-colors",
                    payload.revealMode === "hide-all-guess-one"
                      ? "bg-primary text-primary-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  Hide All, Guess One
                </button>
                <button
                  type="button"
                  disabled={disabled}
                  aria-pressed={payload.revealMode === "hide-one-guess-one"}
                  data-testid="io-mode-hide-one"
                  onClick={() => handleRevealModeChange("hide-one-guess-one")}
                  className={cn(
                    "rounded px-2 py-1 text-xs font-medium transition-colors",
                    payload.revealMode === "hide-one-guess-one"
                      ? "bg-primary text-primary-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  Hide One, Guess One
                </button>
              </fieldset>

              <div className="inline-flex items-center gap-1">
                <button
                  type="button"
                  aria-label="Zoom out canvas"
                  data-testid="io-editor-zoom-out"
                  onClick={() => handleZoomChange(zoom / 1.25)}
                  className="inline-flex min-h-8 min-w-8 items-center justify-center rounded border border-border bg-card px-2 font-medium hover:bg-accent"
                >
                  &minus;
                </button>
                <span
                  data-testid="io-editor-zoom-label"
                  className="min-w-[42px] text-center font-mono text-muted-foreground"
                >
                  {Math.round(zoom * 100)}%
                </span>
                <button
                  type="button"
                  aria-label="Zoom in canvas"
                  data-testid="io-editor-zoom-in"
                  onClick={() => handleZoomChange(zoom * 1.25)}
                  className="inline-flex min-h-8 min-w-8 items-center justify-center rounded border border-border bg-card px-2 font-medium hover:bg-accent"
                >
                  +
                </button>
                <button
                  type="button"
                  aria-label="Reset canvas view"
                  data-testid="io-editor-zoom-reset"
                  onClick={() => {
                    setZoom(1);
                    setPan({ x: 0, y: 0 });
                  }}
                  className="inline-flex min-h-8 items-center rounded border border-border bg-card px-2 font-medium hover:bg-accent"
                >
                  Reset
                </button>
              </div>
            </div>
          </div>

          {/* Interactive pan/zoom SVG canvas */}
          <div
            ref={viewportRef}
            onWheel={handleWheel}
            data-testid="io-editor-viewport"
            className={cn(
              "relative flex max-h-[460px] min-h-[260px] w-full items-center justify-center overflow-hidden rounded-lg border border-border bg-muted/40 select-none",
              tool === "pan"
                ? "cursor-grab"
                : tool === "select"
                  ? "cursor-default"
                  : "cursor-crosshair",
            )}
          >
            {tool === "polygon" ? (
              <div className="absolute top-2 left-2 z-20 flex flex-wrap items-center gap-2 rounded-lg border border-primary/40 bg-card/95 px-2.5 py-1.5 text-xs shadow-sm backdrop-blur-xs">
                <span>Polygon: click to add vertices ({polygonDraft.length})</span>
                <Button
                  type="button"
                  size="sm"
                  disabled={polygonDraft.length < 3}
                  data-testid="io-finish-polygon-button"
                  onClick={handleCommitPolygon}
                >
                  Finish polygon
                </Button>
                {polygonDraft.length > 0 ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setPolygonDraft([])}
                  >
                    Cancel
                  </Button>
                ) : null}
              </div>
            ) : null}
            <div
              className="relative w-full max-w-full origin-center"
              style={{
                aspectRatio: `${w} / ${h}`,
                transform:
                  zoom === 1 && pan.x === 0 && pan.y === 0
                    ? undefined
                    : `translate3d(${pan.x}px, ${pan.y}px, 0) scale(${zoom})`,
              }}
            >
              {resolvedImageUrl ? (
                <img
                  src={resolvedImageUrl}
                  alt="Occlusion base diagram"
                  draggable={false}
                  data-testid="io-editor-base-image"
                  data-asset-id={payload.imageAssetId}
                  className="pointer-events-none block h-full w-full object-contain select-none"
                />
              ) : (
                <div className="flex h-full w-full items-center justify-center bg-muted text-xs text-muted-foreground">
                  Loading base image...
                </div>
              )}

              <svg
                ref={svgRef}
                viewBox={`0 0 ${w} ${h}`}
                preserveAspectRatio="none"
                data-testid="io-editor-svg"
                onPointerDown={handleCanvasPointerDown}
                onPointerMove={handleCanvasPointerMove}
                onPointerUp={handleCanvasPointerUp}
                onPointerCancel={handleCanvasPointerUp}
                onDoubleClick={() => {
                  if (tool === "polygon" && polygonDraft.length >= 3) {
                    handleCommitPolygon();
                  }
                }}
                style={{ touchAction: "none" }}
                className="absolute inset-0 h-full w-full"
              >
                <title>Image Occlusion mask canvas</title>

                {/* Committed shapes */}
                {payload.shapes.map((shape) => {
                  const groupIndex = groupIndexById.get(shape.groupId) ?? 0;
                  const palette =
                    GROUP_PALETTE[groupIndex % GROUP_PALETTE.length] ?? GROUP_PALETTE[0];
                  const isSelected = selectedSet.has(shape.id);
                  const transform = getShapeRotationTransform(shape, w, h);
                  const box = getShapeBoundingBox(shape);
                  const badgeFontSize = Math.max(12, Math.min(w, h) * 0.032);

                  return (
                    <g key={shape.id}>
                      {shape.kind === "rect" ? (
                        <rect
                          x={shape.x * w}
                          y={shape.y * h}
                          width={shape.width * w}
                          height={shape.height * h}
                          rx={3}
                          ry={3}
                          fill={palette.fill}
                          stroke={isSelected ? "#111827" : palette.stroke}
                          strokeWidth={isSelected ? 3 : 2}
                          vectorEffect="non-scaling-stroke"
                          transform={transform}
                          data-testid={`io-shape-${shape.id}`}
                          data-shape-kind="rect"
                          data-group-id={shape.groupId}
                          data-selected={isSelected ? "true" : "false"}
                          onPointerDown={(e) => handleShapePointerDown(e, shape)}
                          className={tool === "select" ? "cursor-move" : undefined}
                        />
                      ) : shape.kind === "ellipse" ? (
                        <ellipse
                          cx={shape.cx * w}
                          cy={shape.cy * h}
                          rx={shape.rx * w}
                          ry={shape.ry * h}
                          fill={palette.fill}
                          stroke={isSelected ? "#111827" : palette.stroke}
                          strokeWidth={isSelected ? 3 : 2}
                          vectorEffect="non-scaling-stroke"
                          transform={transform}
                          data-testid={`io-shape-${shape.id}`}
                          data-shape-kind="ellipse"
                          data-group-id={shape.groupId}
                          data-selected={isSelected ? "true" : "false"}
                          onPointerDown={(e) => handleShapePointerDown(e, shape)}
                          className={tool === "select" ? "cursor-move" : undefined}
                        />
                      ) : (
                        <polygon
                          points={shape.points.map((pt) => `${pt.x * w},${pt.y * h}`).join(" ")}
                          fill={palette.fill}
                          stroke={isSelected ? "#111827" : palette.stroke}
                          strokeWidth={isSelected ? 3 : 2}
                          vectorEffect="non-scaling-stroke"
                          transform={transform}
                          data-testid={`io-shape-${shape.id}`}
                          data-shape-kind="polygon"
                          data-group-id={shape.groupId}
                          data-selected={isSelected ? "true" : "false"}
                          onPointerDown={(e) => handleShapePointerDown(e, shape)}
                          className={tool === "select" ? "cursor-move" : undefined}
                        />
                      )}

                      {/* Group ordinal badge */}
                      <g className="pointer-events-none">
                        <circle
                          cx={box.cx * w}
                          cy={box.cy * h}
                          r={badgeFontSize * 0.72}
                          fill={palette.badgeBg}
                        />
                        <text
                          x={box.cx * w}
                          y={box.cy * h}
                          textAnchor="middle"
                          dominantBaseline="central"
                          fill="#ffffff"
                          fontSize={badgeFontSize * 0.85}
                          fontWeight={700}
                        >
                          {groupIndex + 1}
                        </text>
                      </g>
                    </g>
                  );
                })}

                {/* Active rect/ellipse drag preview */}
                {drawPreview
                  ? (() => {
                      const x1 = Math.min(drawPreview.start.x, drawPreview.current.x) * w;
                      const y1 = Math.min(drawPreview.start.y, drawPreview.current.y) * h;
                      const dw = Math.abs(drawPreview.current.x - drawPreview.start.x) * w;
                      const dh = Math.abs(drawPreview.current.y - drawPreview.start.y) * h;
                      return drawPreview.kind === "rect" ? (
                        <rect
                          x={x1}
                          y={y1}
                          width={dw}
                          height={dh}
                          fill="rgba(37, 99, 235, 0.25)"
                          stroke="#2563eb"
                          strokeWidth={2}
                          strokeDasharray="6 4"
                          vectorEffect="non-scaling-stroke"
                          className="pointer-events-none"
                        />
                      ) : (
                        <ellipse
                          cx={x1 + dw / 2}
                          cy={y1 + dh / 2}
                          rx={dw / 2}
                          ry={dh / 2}
                          fill="rgba(37, 99, 235, 0.25)"
                          stroke="#2563eb"
                          strokeWidth={2}
                          strokeDasharray="6 4"
                          vectorEffect="non-scaling-stroke"
                          className="pointer-events-none"
                        />
                      );
                    })()
                  : null}

                {/* Active polygon draft vertices */}
                {polygonDraft.length > 0 ? (
                  <g className="pointer-events-none">
                    <polyline
                      points={polygonDraft.map((pt) => `${pt.x * w},${pt.y * h}`).join(" ")}
                      fill="rgba(37, 99, 235, 0.16)"
                      stroke="#2563eb"
                      strokeWidth={2}
                      strokeDasharray="5 4"
                      vectorEffect="non-scaling-stroke"
                    />
                    {polygonDraft.map((pt, idx) => (
                      <circle
                        key={pt.id}
                        cx={pt.x * w}
                        cy={pt.y * h}
                        r={handleRadius}
                        fill={idx === 0 ? "#e11d48" : "#2563eb"}
                        stroke="#ffffff"
                        strokeWidth={2}
                        vectorEffect="non-scaling-stroke"
                      />
                    ))}
                  </g>
                ) : null}

                {/* Selection resize & rotate handles for single selected shape */}
                {tool === "select" && singleSelectedShape
                  ? (() => {
                      const box = getShapeBoundingBox(singleSelectedShape);
                      const rotStemY = Math.max(handleRadius * 2, box.y * h - handleRadius * 3.5);
                      return (
                        <g data-testid="io-selection-handles">
                          <rect
                            x={box.x * w}
                            y={box.y * h}
                            width={box.width * w}
                            height={box.height * h}
                            fill="none"
                            stroke="#2563eb"
                            strokeWidth={1.5}
                            strokeDasharray="4 3"
                            vectorEffect="non-scaling-stroke"
                            className="pointer-events-none"
                          />

                          {/* Rotate stem & handle */}
                          <line
                            x1={box.cx * w}
                            y1={box.y * h}
                            x2={box.cx * w}
                            y2={rotStemY}
                            stroke="#2563eb"
                            strokeWidth={1.5}
                            vectorEffect="non-scaling-stroke"
                            className="pointer-events-none"
                          />
                          <circle
                            cx={box.cx * w}
                            cy={rotStemY}
                            r={handleRadius * 1.15}
                            fill="#ffffff"
                            stroke="#2563eb"
                            strokeWidth={2}
                            vectorEffect="non-scaling-stroke"
                            data-testid="io-rotate-handle"
                            onPointerDown={(e) =>
                              handleRotateHandlePointerDown(e, singleSelectedShape)
                            }
                            className="cursor-grab"
                          />

                          {singleSelectedShape.kind === "polygon"
                            ? singleSelectedShape.points.map((pt, vIdx) => (
                                <circle
                                  key={`${singleSelectedShape.id}-pt-${pt.x}-${pt.y}`}
                                  cx={pt.x * w}
                                  cy={pt.y * h}
                                  r={handleRadius * 1.1}
                                  fill="#ffffff"
                                  stroke="#2563eb"
                                  strokeWidth={2}
                                  vectorEffect="non-scaling-stroke"
                                  data-testid={`io-vertex-handle-${vIdx}`}
                                  onPointerDown={(e) =>
                                    handleVertexPointerDown(e, singleSelectedShape, vIdx)
                                  }
                                  className="cursor-move"
                                />
                              ))
                            : RESIZE_HANDLES.map((rh) => {
                                const pos = rh.getPos({
                                  x: box.x * w,
                                  y: box.y * h,
                                  width: box.width * w,
                                  height: box.height * h,
                                });
                                return (
                                  <rect
                                    key={rh.id}
                                    x={pos.x - handleRadius}
                                    y={pos.y - handleRadius}
                                    width={handleRadius * 2}
                                    height={handleRadius * 2}
                                    fill="#ffffff"
                                    stroke="#2563eb"
                                    strokeWidth={2}
                                    vectorEffect="non-scaling-stroke"
                                    data-testid={`io-resize-handle-${rh.id}`}
                                    style={{ cursor: rh.cursor }}
                                    onPointerDown={(e) =>
                                      handleResizeHandlePointerDown(e, singleSelectedShape, rh.id)
                                    }
                                  />
                                );
                              })}
                        </g>
                      );
                    })()
                  : null}
              </svg>
            </div>
          </div>

          {/* Single-shape inspector (Label & Rotation) */}
          {singleSelectedShape ? (
            <div className="flex flex-wrap items-center gap-3 rounded-lg border border-border bg-muted/25 px-3 py-2 text-xs">
              <label className="flex flex-1 items-center gap-2">
                <span className="shrink-0 font-medium text-muted-foreground">Group label</span>
                <input
                  type="text"
                  maxLength={200}
                  disabled={disabled}
                  value={singleSelectedShape.label ?? ""}
                  onChange={(event) => {
                    const nextLabel = event.target.value;
                    const nextShapes = payload.shapes.map((shape) =>
                      shape.id === singleSelectedShape.id
                        ? { ...shape, label: nextLabel || undefined }
                        : shape,
                    );
                    commitPayload({ ...payload, shapes: nextShapes });
                  }}
                  placeholder="Optional label..."
                  className="min-h-8 flex-1 rounded border border-input bg-background px-2 py-1 text-xs text-foreground"
                />
              </label>
              <label className="flex items-center gap-1.5">
                <span className="font-medium text-muted-foreground">Rotation</span>
                <input
                  type="number"
                  min={-180}
                  max={180}
                  step={5}
                  disabled={disabled}
                  value={singleSelectedShape.rotation ?? 0}
                  onChange={(event) => {
                    const deg = Number(event.target.value);
                    if (!Number.isFinite(deg)) return;
                    const nextShapes = payload.shapes.map((shape) =>
                      shape.id === singleSelectedShape.id ? rotateShape(shape, deg) : shape,
                    );
                    commitPayload({ ...payload, shapes: nextShapes });
                  }}
                  className="min-h-8 w-20 rounded border border-input bg-background px-2 py-1 font-mono text-xs text-foreground"
                />
                <span className="text-muted-foreground">deg</span>
              </label>
            </div>
          ) : null}

          {/* Occlusion Groups summary bar */}
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
              <span>
                Occlusion Groups:{" "}
                <strong data-testid="io-group-count" className="font-semibold text-foreground">
                  {groups.length}
                </strong>{" "}
                ({payload.shapes.length} {payload.shapes.length === 1 ? "shape" : "shapes"})
              </span>
              <span>Shift+click or enable Multi-select to Group / Ungroup</span>
            </div>

            {groups.length > 0 ? (
              <ul className="flex flex-wrap gap-1.5" aria-label="Occlusion Groups">
                {groups.map((group, idx) => {
                  const groupShapeIds = group.shapes.map((s) => s.id);
                  const allSelected = groupShapeIds.every((id) => selectedSet.has(id));
                  const palette = GROUP_PALETTE[idx % GROUP_PALETTE.length] ?? GROUP_PALETTE[0];
                  return (
                    <li key={group.groupId}>
                      <div
                        data-testid={`io-group-pill-${idx + 1}`}
                        data-group-id={group.groupId}
                        className={cn(
                          "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium",
                          allSelected
                            ? "border-primary bg-primary/10 text-primary"
                            : "border-border bg-card text-foreground",
                        )}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            setTool("select");
                            setSelectedIds(groupShapeIds);
                          }}
                          className="inline-flex items-center gap-1.5 focus-visible:outline-none"
                        >
                          <span
                            className="inline-block h-2.5 w-2.5 rounded-full"
                            style={{ backgroundColor: palette.badgeBg }}
                            aria-hidden="true"
                          />
                          <span>
                            Group {idx + 1}
                            {group.label ? `: ${group.label}` : ""} ({group.shapes.length})
                          </span>
                        </button>
                        <button
                          type="button"
                          disabled={disabled}
                          aria-label={`Remove Occlusion Group ${idx + 1}`}
                          data-testid={`io-remove-group-${idx + 1}`}
                          onClick={() => handleDeleteGroup(group.groupId)}
                          className="ml-0.5 rounded-full px-1 text-muted-foreground hover:bg-destructive/15 hover:text-destructive-text"
                        >
                          &times;
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            ) : (
              <p className="text-xs text-muted-foreground">
                Draw at least one Rectangle, Ellipse, or Polygon mask over the image to generate a
                Card.
              </p>
            )}

            {restorableOrphanedGroups.length > 0 ? (
              <div
                data-testid="io-orphaned-groups-panel"
                className="mt-2 space-y-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-xs"
              >
                <div className="space-y-0.5">
                  <p className="font-semibold text-amber-950 dark:text-amber-100">
                    Restore orphaned Occlusion Group from Trash
                  </p>
                  <p className="text-amber-900/90 dark:text-amber-200/90">
                    Add a mask or assign your selected shape to an orphaned group ID below, then
                    save the Note to reactivate its Card with Scheduling State intact.
                  </p>
                </div>
                <ul className="space-y-1.5" aria-label="Orphaned Occlusion Groups">
                  {restorableOrphanedGroups.map((orphan) => (
                    <li
                      key={orphan.generationKey}
                      data-testid={`io-orphan-group-item-${orphan.generationKey}`}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-500/30 bg-background/80 px-2.5 py-1.5"
                    >
                      <div className="min-w-0">
                        <span className="font-medium text-foreground">{orphan.label}</span>
                        <span className="ml-2 font-mono text-[11px] text-muted-foreground">
                          {orphan.generationKey}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={disabled}
                          data-testid={`io-restore-orphan-new-${orphan.generationKey}`}
                          onClick={() => handleRestoreOrphanedGroupAsNewShape(orphan.generationKey)}
                        >
                          Add mask for group
                        </Button>
                        {selectedShapes.length > 0 ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={disabled}
                            data-testid={`io-restore-orphan-assign-${orphan.generationKey}`}
                            onClick={() =>
                              handleAssignSelectedShapesToOrphanedGroup(orphan.generationKey)
                            }
                          >
                            Assign selected shape
                          </Button>
                        ) : null}
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
          </div>
        </>
      )}
    </section>
  );
}
