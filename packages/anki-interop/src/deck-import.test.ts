import { expect, test } from "bun:test";
import { buildAnkiArchiveFixture } from "./archive-fixtures";
import { mapAnkiDeckPreset, readAnkiArchive } from "./index";
import { ProtobufWriter } from "./protobuf";

test("maps supported legacy Deck Preset options and reports unsupported live scheduling", () => {
  using archive = readAnkiArchive(
    buildAnkiArchiveFixture({
      version: 2,
      configureDatabase(db) {
        db.run(`UPDATE col SET conf = json_set(conf, '$.fsrs', json('false'), '$.cardStateCustomizer', 'script'),
        dconf = json_set(dconf, '$."1".new.delays', json('[2,15]'), '$."1".lapse.delays', json('[5]'),
          '$."1".new.bury', json('true'), '$."1".rev.perDay', 120, '$."1".new.perDay', 19,
          '$."1".rev.maxIvl', 1000, '$."1".maxTaken', 45, '$."1".lapse.leechFails', 4,
          '$."1".desiredRetention', 0.93, '$."1".newSortOrder', 4, '$."1".reviewOrder', 3,
          '$."1".easyDaysPercentages', json('[0.5,1,1,1,1,1,0.25]'))`);
      },
    }),
  );
  const source = archive.decoded.deckConfigs[0];
  if (!source) throw new Error("Expected Deck Preset fixture");
  const mapped = mapAnkiDeckPreset(source, archive.decoded.collection);
  expect(mapped.config).toMatchObject({
    desiredRetention: 0.93,
    maximumInterval: 1000,
    newPerDay: 19,
    reviewsPerDay: 120,
    learningStepsMinutes: [2, 15],
    relearningStepsMinutes: [5],
    maxAnswerSeconds: 45,
    buryNewSiblings: true,
    buryReviewSiblings: false,
    leechThreshold: 4,
    leechAction: "tag_only",
    newSortOrder: "random",
    reviewSortOrder: "ascending_intervals",
    easyDays: { mon: 0.5, tue: 1, wed: 1, thu: 1, fri: 1, sat: 1, sun: 0.25 },
  });
  expect(mapped.issues).toEqual(
    expect.arrayContaining([
      "Live SM-2 scheduling is unsupported; using FSRS defaults",
      "Custom Scheduling JavaScript is unsupported and was not imported",
    ]),
  );
});

test("preserves packed FSRS-6 weights while substituting defaults for invalid supported options", () => {
  const weights = [
    0.21, 1.29, 2.31, 8.29, 6.41, 0.83, 3.01, 0.01, 1.87, 0.17, 0.79, 1.48, 0.06, 0.27, 1.65, 0.61,
    1.87, 0.54, 0.09, 0.07, 0.15,
  ];
  using archive = readAnkiArchive(
    buildAnkiArchiveFixture({
      version: 3,
      configureDatabase(db) {
        const writer = new ProtobufWriter();
        writer.writePackedFloats(6, weights);
        writer.writePackedFloats(1, [0]);
        writer.writePackedFloats(2, [7.5]);
        writer.writeUint32(16, 40000);
        writer.writeFloat32(37, 0.99);
        db.run("UPDATE deck_config SET config = ?", [writer.finish()]);
        db.run("INSERT INTO config VALUES ('fsrs', 0, 0, ?)", [Buffer.from("true")]);
      },
    }),
  );
  const source = archive.decoded.deckConfigs[0];
  if (!source) throw new Error("Expected Deck Preset fixture");
  const { config, issues } = mapAnkiDeckPreset(source, archive.decoded.collection);
  expect(config).toMatchObject({
    fsrsWeights: weights,
    desiredRetention: 0.99,
    learningStepsMinutes: [1, 10],
    relearningStepsMinutes: [7.5],
    maximumInterval: 36500,
  });
  expect(issues).toEqual(
    expect.arrayContaining([
      "Invalid Deck Preset option (learningStepsMinutes); using OpenStudy defaults",
      "Invalid Deck Preset option (maximumInterval); using OpenStudy defaults",
    ]),
  );
});
