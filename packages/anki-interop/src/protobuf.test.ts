import { describe, expect, test } from "bun:test";
import {
  decodeDeckCommon,
  decodeDeckConfig,
  decodeDeckKindContainer,
  decodeFieldConfig,
  decodeMediaEntries,
  decodeNotetypeConfig,
  decodePackageMetadata,
  decodeTemplateConfig,
  encodeDeckCommon,
  encodeDeckConfig,
  encodeDeckKindContainer,
  encodeFieldConfig,
  encodeMediaEntries,
  encodeNotetypeConfig,
  encodePackageMetadata,
  encodeTemplateConfig,
  ProtobufDecodeError,
} from "./protobuf";

describe("Anki protobuf wire codec", () => {
  test("encodes and decodes PackageMetadata matching exact Anki wire bytes (0x08 0x03 for V3)", () => {
    const v3Bytes = encodePackageMetadata({ version: 3 });
    expect(Array.from(v3Bytes)).toEqual([0x08, 0x03]);
    expect(decodePackageMetadata(v3Bytes)).toEqual({ version: 3 });

    expect(decodePackageMetadata(new Uint8Array([0x08, 0x01]))).toEqual({ version: 1 });
    expect(decodePackageMetadata(new Uint8Array([0x08, 0x04]))).toEqual({ version: 4 });
    expect(decodePackageMetadata(new Uint8Array([]))).toEqual({ version: 0 });
  });

  test("rejects truncated or malformed protobuf payloads", () => {
    // Truncated varint
    expect(() => decodePackageMetadata(new Uint8Array([0x08, 0x80]))).toThrow(ProtobufDecodeError);
    // Truncated length-delimited field
    expect(() => decodeMediaEntries(new Uint8Array([0x0a, 0x10, 0x01, 0x02]))).toThrow(
      ProtobufDecodeError,
    );
    // Invalid wire type 6
    expect(() => decodePackageMetadata(new Uint8Array([0x0e]))).toThrow(ProtobufDecodeError);
  });

  test("round-trips MediaEntries with SHA-1 bytes and optional legacy_zip_filename (field 255)", () => {
    const sha1 = new Uint8Array(20);
    for (let i = 0; i < 20; i++) sha1[i] = i + 1;

    const encoded = encodeMediaEntries({
      entries: [
        { name: "cell.png", size: 1234, sha1, legacyZipFilename: null },
        { name: "audio.mp3", size: 5678, sha1, legacyZipFilename: 42 },
      ],
    });
    const decoded = decodeMediaEntries(encoded);
    expect(decoded.entries).toHaveLength(2);
    expect(decoded.entries[0]?.name).toBe("cell.png");
    expect(decoded.entries[0]?.size).toBe(1234);
    expect(decoded.entries[0]?.sha1).toEqual(sha1);
    expect(decoded.entries[0]?.legacyZipFilename).toBeNull();
    expect(decoded.entries[1]?.legacyZipFilename).toBe(42);
  });

  test("round-trips Notetype.Config, Field.Config, and Template.Config", () => {
    const ntBytes = encodeNotetypeConfig({
      kind: "cloze",
      sortFieldIndex: 1,
      css: ".card { color: black; }",
      latexPre: "\\documentclass{article}",
      latexPost: "\\end{document}",
      latexSvg: true,
      requirements: [{ cardOrdinal: 0, kind: "any", fieldOrdinals: [0, 2] }],
      originalStockKind: "image_occlusion",
      originalId: 1700000000123n,
    });
    const nt = decodeNotetypeConfig(ntBytes);
    expect(nt).toEqual({
      kind: "cloze",
      sortFieldIndex: 1,
      css: ".card { color: black; }",
      latexPre: "\\documentclass{article}",
      latexPost: "\\end{document}",
      latexSvg: true,
      requirements: [{ cardOrdinal: 0, kind: "any", fieldOrdinals: [0, 2] }],
      originalStockKind: "image_occlusion",
      originalId: 1700000000123n,
    });

    const fieldBytes = encodeFieldConfig({
      sticky: true,
      rtl: false,
      fontName: "Arial",
      fontSize: 20,
      description: "Occlusion shapes",
      plainText: true,
      collapsed: false,
      excludeFromSearch: true,
      id: 9223372036854775807n,
      tag: 0,
      preventDeletion: true,
    });
    expect(decodeFieldConfig(fieldBytes)).toEqual({
      sticky: true,
      rtl: false,
      fontName: "Arial",
      fontSize: 20,
      description: "Occlusion shapes",
      plainText: true,
      collapsed: false,
      excludeFromSearch: true,
      id: 9223372036854775807n,
      tag: 0,
      preventDeletion: true,
    });

    const tmplBytes = encodeTemplateConfig({
      questionFormat: "{{Front}}",
      answerFormat: "{{FrontSide}}<hr>{{Back}}",
      browserQuestionFormat: "{{Front}}",
      browserAnswerFormat: "{{Back}}",
      targetDeckId: 123456,
      browserFontName: "Inter",
      browserFontSize: 16,
      id: 555666777n,
    });
    expect(decodeTemplateConfig(tmplBytes)).toEqual({
      questionFormat: "{{Front}}",
      answerFormat: "{{FrontSide}}<hr>{{Back}}",
      browserQuestionFormat: "{{Front}}",
      browserAnswerFormat: "{{Back}}",
      targetDeckId: 123456,
      browserFontName: "Inter",
      browserFontSize: 16,
      id: 555666777n,
    });
  });

  test("round-trips Deck.Common and Deck.KindContainer (normal and filtered)", () => {
    const commonBytes = encodeDeckCommon({
      studyCollapsed: true,
      browserCollapsed: false,
      lastDayStudied: 42,
      newStudied: 10,
      reviewStudied: 25,
      learningStudied: 3,
      millisecondsStudied: 90_000,
    });
    expect(decodeDeckCommon(commonBytes)).toEqual({
      studyCollapsed: true,
      browserCollapsed: false,
      lastDayStudied: 42,
      newStudied: 10,
      reviewStudied: 25,
      learningStudied: 3,
      millisecondsStudied: 90_000,
    });

    const normalBytes = encodeDeckKindContainer({
      kind: "normal",
      configId: 1,
      extendNew: 5,
      extendReview: 10,
      description: "Biology deck",
      markdownDescription: true,
      reviewLimit: 150,
      newLimit: 25,
      reviewLimitToday: { limit: 180, today: 42 },
      newLimitToday: { limit: 30, today: 42 },
      desiredRetention: 0.92,
    });
    const decodedNormal = decodeDeckKindContainer(normalBytes);
    expect(decodedNormal.kind).toBe("normal");
    if (decodedNormal.kind === "normal") {
      expect(decodedNormal.configId).toBe(1);
      expect(decodedNormal.reviewLimit).toBe(150);
      expect(decodedNormal.newLimit).toBe(25);
      expect(decodedNormal.reviewLimitToday).toEqual({ limit: 180, today: 42 });
      expect(decodedNormal.desiredRetention).toBeCloseTo(0.92, 5);
    }

    const filteredBytes = encodeDeckKindContainer({
      kind: "filtered",
      reschedule: false,
      searchTerms: [{ search: "tag:exam is:due", limit: 50, order: 6 }],
      legacyDelays: [1, 10],
      previewDelay: 10,
      previewHardSecs: 600,
      previewGoodSecs: 900,
      previewAgainSecs: 60,
    });
    const decodedFiltered = decodeDeckKindContainer(filteredBytes);
    expect(decodedFiltered).toEqual({
      kind: "filtered",
      reschedule: false,
      searchTerms: [{ search: "tag:exam is:due", limit: 50, order: 6 }],
      legacyDelays: [1, 10],
      previewDelay: 10,
      previewHardSecs: 600,
      previewGoodSecs: 900,
      previewAgainSecs: 60,
    });
  });

  test("round-trips DeckConfig.Config including 21 FSRS-6 floats and easy days", () => {
    const fsrs6 = [
      0.212, 1.2931, 2.3065, 8.2956, 6.4133, 0.8334, 3.0194, 0.001, 1.8722, 0.1666, 0.796, 1.4835,
      0.0614, 0.2629, 1.6483, 0.6014, 1.8729, 0.5425, 0.0912, 0.0658, 0.1542,
    ];
    const encoded = encodeDeckConfig({
      learnSteps: [1, 10],
      relearnSteps: [10],
      fsrsParams4: [],
      fsrsParams5: [],
      fsrsParams6: fsrs6,
      easyDaysPercentages: [1, 1, 1, 1, 1, 0.5, 0.5],
      newPerDay: 20,
      reviewsPerDay: 200,
      initialEase: 2.5,
      easyMultiplier: 1.3,
      hardMultiplier: 1.2,
      lapseMultiplier: 0,
      intervalMultiplier: 1.0,
      maximumReviewInterval: 36500,
      minimumLapseInterval: 1,
      graduatingIntervalGood: 1,
      graduatingIntervalEasy: 4,
      newCardInsertOrder: "random",
      leechAction: "tag_only",
      leechThreshold: 8,
      disableAutoplay: true,
      capAnswerTimeToSecs: 60,
      showTimer: true,
      skipQuestionWhenReplayingAnswer: true,
      buryNew: true,
      buryReviews: true,
      buryInterdayLearning: false,
      newMix: 2,
      interdayLearningMix: 1,
      newCardSortOrder: 3,
      reviewOrder: 7,
      newCardGatherPriority: 1,
      desiredRetention: 0.9,
      historicalRetention: 0.88,
      stopTimerOnAnswer: true,
      waitForAudio: true,
      ignoreRevlogsBeforeDate: "2024-01-01",
    });

    const decoded = decodeDeckConfig(encoded);
    expect(decoded.learnSteps).toEqual([1, 10]);
    expect(decoded.relearnSteps).toEqual([10]);
    expect(decoded.fsrsParams6).toHaveLength(21);
    for (let i = 0; i < fsrs6.length; i++) {
      expect(decoded.fsrsParams6[i]).toBeCloseTo(fsrs6[i] ?? 0, 4);
    }
    expect(decoded.newCardInsertOrder).toBe("random");
    expect(decoded.leechAction).toBe("tag_only");
    expect(decoded.desiredRetention).toBeCloseTo(0.9, 5);
    expect(decoded.historicalRetention).toBeCloseTo(0.88, 5);
    expect(decoded.ignoreRevlogsBeforeDate).toBe("2024-01-01");
  });
});
