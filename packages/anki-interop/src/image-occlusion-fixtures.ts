import { createTestPngBytes } from "@openstudy/config/test-media-fixtures";
import { buildAnkiArchiveFixture } from "./archive-fixtures";
import { IOE_BACK, IOE_CSS, IOE_FRONT } from "./io-enhanced-stock-fixture";
import {
  ANKI_IO_BACK,
  ANKI_IO_CSS,
  ANKI_IO_FIELDS,
  ANKI_IO_FRONT,
} from "./native-image-occlusion-export";
import { ProtobufWriter } from "./protobuf";

export const NATIVE_IO_MASKS = [
  "{{c1::image-occlusion:rect:left=.3:top=.1:width=.2:height=.2:angle=2500:oi=1}}",
  "{{c3::image-occlusion:ellipse:left=.6:top=.2:rx=.05:ry=.2:angle=2500:oi=1}}",
  "{{c1::image-occlusion:polygon:left=.2:top=.6:points=.1,.1 .2,.1 .15,.2:oi=1}}",
].join("<br>");

function config(write: (writer: ProtobufWriter) => void) {
  const writer = new ProtobufWriter();
  write(writer);
  return writer.finish();
}

export function buildNativeImageOcclusionFixture(
  masks = NATIVE_IO_MASKS,
  ordinals = [0, 2],
  canonical = false,
) {
  return buildAnkiArchiveFixture({
    version: 3,
    media: [{ filename: "diagram.png", bytes: createTestPngBytes(100, 50) }],
    configureDatabase(db) {
      db.run("UPDATE notetypes SET name = ?, config = ?", [
        canonical ? "Image Occlusion" : "Anki Native IO",
        config((writer) => {
          writer.writeUint32(1, 1);
          writer.writeUint32(2, 2);
          writer.writeString(
            3,
            canonical
              ? ANKI_IO_CSS
              : `#image-occlusion-canvas {
    --inactive-shape-color: #ffeba2;
    --active-shape-color: #ff8e8e;
    --inactive-shape-border: 1px #212121;
    --active-shape-border: 1px #212121;
    --highlight-shape-color: #ff8e8e00;
    --highlight-shape-border: 1px #ff8e8e;
}
.card { font-family: arial; font-size: 20px; text-align: center; color: black; background-color: white; }`,
          );
          writer.writeUint32(9, 6);
        }),
      ]);
      db.run("DELETE FROM fields");
      const names = canonical ? ANKI_IO_FIELDS : ["Regions", "Bild", "Title", "Extra", "Comments"];
      for (const [ordinal, name] of names.entries()) {
        db.run("INSERT INTO fields VALUES (100, ?, ?, ?)", [
          ordinal,
          name,
          config((writer) => writer.writeUint32(10, ordinal)),
        ]);
      }
      const front = `{{#Title}}<div>{{Title}}</div>{{/Title}}
<div style="display: none">{{cloze:Regions}}</div>
<div id="err"></div>
<div id="image-occlusion-container">{{Bild}}<canvas id="image-occlusion-canvas"></canvas></div>
<script>
try {
    anki.imageOcclusion.setup();
} catch (exc) {
    document.getElementById("err").innerHTML = \`Error loading image occlusion<br><br>\${exc}\`;
}
</script>`;
      db.run("UPDATE templates SET name = ?, config = ?", [
        canonical ? "Image Occlusion" : "Card 1",
        config((writer) => {
          writer.writeString(1, canonical ? ANKI_IO_FRONT : front);
          writer.writeString(
            2,
            canonical
              ? ANKI_IO_BACK
              : `${front}\n<div><button id="toggle">Toggle Masks</button></div>\n{{#Extra}}<div>{{Extra}}</div>{{/Extra}}`,
          );
        }),
      ]);
      db.run("UPDATE decks SET name = 'Native IO'");
      db.run("UPDATE notes SET flds = ?", [
        [masks, '<img src="diagram.png">', "<b>Title</b>", "Back information", "Comments"].join(
          "\x1f",
        ),
      ]);
      for (const [index, ordinal] of ordinals.entries()) {
        if (index === 0) db.run("UPDATE cards SET ord = ?", [ordinal]);
        else
          db.run(
            "INSERT INTO cards SELECT ?,nid,did,?,mod,usn,type,queue,due,ivl,factor,reps,lapses,left,odue,odid,flags,data FROM cards WHERE id=20",
            [20 + index, ordinal],
          );
      }
    },
  });
}

export function buildImageOcclusionEnhancedFixture(options?: {
  readonly unsafeMask?: boolean;
  readonly missingMask?: boolean;
  readonly customTemplate?: boolean;
  readonly cssSuffix?: string;
  readonly singleTarget?: "ao" | "oa";
  readonly shiftedQuestion?: boolean;
}) {
  const group = `12345678123412341234123456789012-${options?.singleTarget ?? "ao"}`;
  const xml = (masks: string) =>
    new TextEncoder().encode(
      `<svg xmlns="http://www.w3.org/2000/svg" xmlns:se="http://svg-edit.googlecode.com" width="100" height="50"><g><title>Layer 1</title>${masks}</g></svg>`,
    );
  const left = `<rect x="10" y="10" width="20" height="20" fill="#FFEBA2" id="${group}-1"/>`;
  const right = `<rect x="60" y="10" width="20" height="20" fill="#FFEBA2" id="${group}-2"/>`;
  const target = (shape: string) =>
    shape.replace('fill="#FFEBA2"', 'fill="#FF7E7E" class="qshape"');
  return buildAnkiArchiveFixture({
    version: 1,
    media: [
      { filename: "diagram.png", bytes: createTestPngBytes(100, 50) },
      { filename: `${group}-O.svg`, bytes: xml(options?.singleTarget ? left : `${left}${right}`) },
      {
        filename: `${group}-1-Q.svg`,
        bytes: xml(
          options?.unsafeMask
            ? '<image href="https://outside.invalid/mask.png"/>'
            : options?.singleTarget
              ? target(options.shiftedQuestion ? left.replace('x="10"', 'x="11"') : left)
              : `${target(left)}${right}`,
        ),
      },
      ...(options?.missingMask
        ? []
        : [{ filename: `${group}-1-A.svg`, bytes: xml(options?.singleTarget ? "" : right) }]),
      ...(options?.singleTarget
        ? []
        : [
            { filename: `${group}-2-Q.svg`, bytes: xml(`${left}${target(right)}`) },
            { filename: `${group}-2-A.svg`, bytes: xml(left) },
          ]),
    ],
    configureDatabase(db) {
      db.run(`UPDATE col SET decks = json_set(decks, '$."1".name', ?)`, [
        options?.singleTarget ? "Enhanced Native IO" : "Enhanced IO",
      ]);
      const fields = [
        "ID (hidden)",
        "Header",
        "Image",
        "Question Mask",
        "Footer",
        "Remarks",
        "Sources",
        "Extra 1",
        "Extra 2",
        "Answer Mask",
        "Original Mask",
      ];
      db.run("UPDATE col SET models = ?", [
        JSON.stringify({
          100: {
            id: 100,
            name: "Image Occlusion Enhanced",
            sortf: 1,
            type: 0,
            mod: 1700000000,
            css: IOE_CSS + (options?.cssSuffix ?? ""),
            flds: fields.map((name, ord) => ({
              name,
              ord,
              sticky: false,
              rtl: false,
              font: "Arial",
              size: 20,
            })),
            tmpls: [
              {
                name: "IO Card",
                ord: 0,
                qfmt: options?.customTemplate
                  ? `${IOE_FRONT}<script>pycmd('not-in-sandbox')</script>`
                  : IOE_FRONT,
                afmt: IOE_BACK,
              },
            ],
          },
        }),
      ]);
      const img = (filename: string) => `<img src="${filename}">`;
      const noteData = (n: number) =>
        [
          `${group}-${n}`,
          `Enhanced ${n}`,
          img("diagram.png"),
          img(`${group}-${n}-Q.svg`),
          options?.singleTarget ? "" : "Footer",
          "Remarks",
          "",
          "",
          "",
          img(`${group}-${n}-A.svg`),
          img(`${group}-O.svg`),
        ].join("\x1f");
      db.run("UPDATE notes SET flds = ?, guid = ?", [
        noteData(1),
        options?.singleTarget ? "ioe-native" : "ioe-1",
      ]);
      if (options?.singleTarget) {
        db.run("UPDATE cards SET type = 1");
        return;
      }
      db.run(
        "INSERT INTO notes SELECT 11,'ioe-2',mid,mod,usn,tags,?,sfld,csum,flags,data FROM notes WHERE id=10",
        [noteData(2)],
      );
      db.run(
        "INSERT INTO cards SELECT 21,11,did,ord,mod,usn,type,queue,due,ivl,factor,reps,lapses,left,odue,odid,flags,data FROM cards WHERE id=20",
      );
    },
  });
}
