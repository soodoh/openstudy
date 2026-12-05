import {
  getImageOcclusionGroups,
  type ImageOcclusionPayload,
  type ImageOcclusionShape,
} from "@openstudy/domain";
import { decodeNativeAnkiImageOcclusion, MAX_CLOZE_NUMBER } from "./native-image-occlusion";

// Stock Anki presentation; the imageOcclusion bridge draws the native masks.
export const ANKI_IO_FIELDS = ["Occlusion", "Image", "Header", "Back Extra", "Comments"] as const;
export const ANKI_IO_CSS = `#image-occlusion-canvas {
    --inactive-shape-color: #ffeba2;
    --active-shape-color: #ff8e8e;
    --inactive-shape-border: 1px #212121;
    --active-shape-border: 1px #212121;
    --highlight-shape-color: #ff8e8e00;
    --highlight-shape-border: 1px #ff8e8e;
}
.card { font-family: arial; font-size: 20px; text-align: center; color: black; background-color: white; }`;
export const ANKI_IO_FRONT = `{{#Header}}<div>{{Header}}</div>{{/Header}}
<div style="display: none">{{cloze:Occlusion}}</div>
<div id="err"></div>
<div id="image-occlusion-container">{{Image}}<canvas id="image-occlusion-canvas"></canvas></div>
<script>
try {
    anki.imageOcclusion.setup();
} catch (exc) {
    document.getElementById("err").innerHTML = \`Error loading image occlusion<br><br>\${exc}\`;
}
</script>`;
export const ANKI_IO_BACK = `${ANKI_IO_FRONT}
<div><button id="toggle">Toggle Masks</button></div>
{{#Back Extra}}<div>{{Back Extra}}</div>{{/Back Extra}}`;

function coord(value: number): string {
  return value.toFixed(10).replace(/0+$/, "").replace(/\.$/, "");
}

function shapeGrammar(shape: ImageOcclusionShape, image: ImageOcclusionPayload): string {
  if (shape.kind === "polygon") {
    const left = Math.min(...shape.points.map(({ x }) => x));
    const top = Math.min(...shape.points.map(({ y }) => y));
    return `polygon:left=${coord(left)}:top=${coord(top)}:points=${shape.points.map(({ x, y }) => `${coord(x - left)},${coord(y - top)}`).join(" ")}`;
  }
  const rx = shape.kind === "rect" ? shape.width / 2 : shape.rx;
  const ry = shape.kind === "rect" ? shape.height / 2 : shape.ry;
  const cx = shape.kind === "rect" ? shape.x + rx : shape.cx;
  const cy = shape.kind === "rect" ? shape.y + ry : shape.cy;
  const units = Math.round(((shape.rotation ?? 0) * 10_000) / 360);
  const angle = (units / 10_000) * 2 * Math.PI;
  const ratio = image.naturalWidth / image.naturalHeight;
  // Undo Anki's top-left rotation pivot in pixel space to preserve the native center.
  const left = cx - rx * Math.cos(angle) + (ry * Math.sin(angle)) / ratio;
  const top = cy - rx * Math.sin(angle) * ratio - ry * Math.cos(angle);
  const size =
    shape.kind === "rect"
      ? `width=${coord(shape.width)}:height=${coord(shape.height)}`
      : `rx=${coord(rx)}:ry=${coord(ry)}`;
  return `${shape.kind}:left=${coord(left)}:top=${coord(top)}:${size}${units ? `:angle=${units}` : ""}`;
}

export function encodeNativeAnkiImageOcclusion(payload: ImageOcclusionPayload) {
  const groups = getImageOcclusionGroups(payload);
  if (!groups.length || groups.length > MAX_CLOZE_NUMBER) return null;
  const ordinals = new Map<string, number>();
  const used = new Set<number>();
  for (const { groupId } of groups) {
    const match = /^c([1-9]\d{0,2})$/.exec(groupId);
    const ordinal = Number(match?.[1]);
    if (ordinal > 0 && ordinal <= MAX_CLOZE_NUMBER) {
      ordinals.set(groupId, ordinal - 1);
      used.add(ordinal - 1);
    }
  }
  let next = 0;
  for (const { groupId } of groups) {
    if (ordinals.has(groupId)) continue;
    while (used.has(next)) next++;
    ordinals.set(groupId, next++);
  }
  const hideAll = payload.revealMode === "hide-all-guess-one";
  const field = payload.shapes
    .map(
      (shape) =>
        `{{c${(ordinals.get(shape.groupId) ?? 0) + 1}::image-occlusion:${shapeGrammar(shape, payload)}${hideAll ? ":oi=1" : ""}}}`,
    )
    .join("<br>");
  const decoded = decodeNativeAnkiImageOcclusion(field, {
    assetId: payload.imageAssetId,
    width: payload.naturalWidth,
    height: payload.naturalHeight,
  });
  return decoded.ok ? { field, ordinals } : null;
}
