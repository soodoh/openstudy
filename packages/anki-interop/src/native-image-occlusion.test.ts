import { expect, test } from "bun:test";
import { decodeNativeAnkiImageOcclusion } from "./index";

const image = { assetId: "fixture-image", width: 200, height: 100 };
const rect = "image-occlusion:rect:left=.25:top=.25:width=.2:height=.1";

function mask(ordinal: string, body = rect) {
  return `{{c${ordinal}::${body}}}`;
}

test("native Anki IO rotates a square-edged rectangle around its top left in pixel space", () => {
  const decoded = decodeNativeAnkiImageOcclusion(
    mask("500", `${rect.replace("top=.25", "top=.65")}:angle=-2500`),
    image,
  );
  if (!decoded.ok) throw new Error(decoded.reason);
  expect(decoded.payload.revealMode).toBe("hide-one-guess-one");
  expect(decoded.payload.shapes).toMatchObject([
    {
      groupId: "c500",
      kind: "polygon",
      points: [
        { x: 0.25, y: 0.65 },
        { x: 0.25, y: 0.25 },
        { x: 0.3, y: 0.25 },
        { x: 0.3, y: 0.65 },
      ],
    },
  ]);
});

test.each([
  [mask("0"), /non-generating c0/],
  [mask("1,2"), /overlapping ordinal memberships/],
  [mask("501"), /outside the supported/],
  [mask("1", "image-occlusion:text:left=.1:top=.1:text=Text"), /text shape/],
  [mask("1", `${rect}:fill=#ffeba200`), /mask style/],
  [mask("1", `${rect}:stroke-width=4`), /geometry/],
  [`${mask("1", `${rect}:oi=1`)}<br />${mask("2")}`, /mixes per-shape reveal modes/],
  [mask("1", `${rect.replace("left=.25", "left=.1")}:angle=5000`), /clipping or distortion/],
])("native Anki IO rejects the whole field %s", (source, reason) => {
  expect(decodeNativeAnkiImageOcclusion(`${mask("3")}<br>${source}`, image)).toMatchObject({
    ok: false,
    reason: expect.stringMatching(reason),
  });
});

test("native Anki IO rejects masks that collapse at study rendering precision", () => {
  const small = { ...image, width: 16, height: 16 };
  const result = decodeNativeAnkiImageOcclusion(
    mask("1", "image-occlusion:ellipse:left=.25:top=.25:rx=.0001:ry=.0001"),
    small,
  );
  expect(result).toMatchObject({ ok: false, reason: expect.stringMatching(/quantization/) });
});
