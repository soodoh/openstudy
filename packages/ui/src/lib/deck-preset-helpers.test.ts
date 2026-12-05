import { describe, expect, test } from "bun:test";
import { DEFAULT_DECK_PRESET_CONFIG, FSRS_6_DEFAULT_WEIGHTS } from "@openstudy/domain";
import {
  classifyEasyDayWeight,
  didFsrsWeightsChange,
  didSchedulingParametersChange,
  formatFsrsWeightsInput,
  formatStepsMinutesInput,
  getRecommendedRescheduleMode,
  getSupportedTimezoneOptions,
  parseFsrsWeightsInput,
  parseStepsMinutesInput,
  weightFromEasyDayMode,
} from "./deck-preset-helpers";

describe("deck-preset-helpers", () => {
  test("parses and formats 17/19/21-parameter FSRS weights and rejects invalid counts or values", () => {
    const formatted = formatFsrsWeightsInput(FSRS_6_DEFAULT_WEIGHTS);
    const parsed21 = parseFsrsWeightsInput(formatted);
    expect(parsed21.ok).toBe(true);
    if (parsed21.ok) {
      expect(parsed21.weights).toEqual([...FSRS_6_DEFAULT_WEIGHTS]);
    }

    const parsed17 = parseFsrsWeightsInput(FSRS_6_DEFAULT_WEIGHTS.slice(0, 17).join(" "));
    expect(parsed17.ok).toBe(true);

    const parsed19 = parseFsrsWeightsInput(FSRS_6_DEFAULT_WEIGHTS.slice(0, 19).join(", "));
    expect(parsed19.ok).toBe(true);

    expect(parseFsrsWeightsInput("0.1, 0.2, 0.3").ok).toBe(false);
    expect(parseFsrsWeightsInput(FSRS_6_DEFAULT_WEIGHTS.map(() => -1).join(", ")).ok).toBe(false);
    expect(parseFsrsWeightsInput("not a number").ok).toBe(false);
  });

  test("parses and formats learning/relearning steps including empty list and unit suffixes", () => {
    expect(parseStepsMinutesInput("")).toEqual({ ok: true, steps: [] });
    expect(parseStepsMinutesInput("1, 10")).toEqual({ ok: true, steps: [1, 10] });
    expect(parseStepsMinutesInput("1m 10m 1h 1d")).toEqual({
      ok: true,
      steps: [1, 10, 60, 1440],
    });
    expect(parseStepsMinutesInput("0, 10").ok).toBe(false);
    expect(parseStepsMinutesInput("-5").ok).toBe(false);
    expect(parseStepsMinutesInput("abc").ok).toBe(false);
    expect(formatStepsMinutesInput([1, 10])).toBe("1, 10");
    expect(formatStepsMinutesInput([])).toBe("");
  });

  test("maps Easy Days weights between Normal/Reduced/Minimum/Custom percentages", () => {
    expect(classifyEasyDayWeight(1)).toBe("normal");
    expect(classifyEasyDayWeight(0.5)).toBe("reduced");
    expect(classifyEasyDayWeight(0)).toBe("minimum");
    expect(classifyEasyDayWeight(0.75)).toBe("custom");

    expect(weightFromEasyDayMode("normal")).toBe(1);
    expect(weightFromEasyDayMode("reduced")).toBe(0.5);
    expect(weightFromEasyDayMode("minimum")).toBe(0);
    expect(weightFromEasyDayMode("custom", 75)).toBe(0.75);
    expect(weightFromEasyDayMode("custom", 150)).toBe(1);
    expect(weightFromEasyDayMode("custom", -10)).toBe(0);
  });

  test("detects FSRS weight changes and recommends replay_history vs memory_state reschedule mode", () => {
    const modifiedWeights = [...FSRS_6_DEFAULT_WEIGHTS];
    modifiedWeights[0] = 0.5;

    expect(didFsrsWeightsChange(FSRS_6_DEFAULT_WEIGHTS, FSRS_6_DEFAULT_WEIGHTS)).toBe(false);
    expect(didFsrsWeightsChange(FSRS_6_DEFAULT_WEIGHTS, modifiedWeights)).toBe(true);

    const same = DEFAULT_DECK_PRESET_CONFIG;
    const onlyLimitsChanged = { ...same, newPerDay: 50 };
    const retentionChanged = { ...same, desiredRetention: 0.94 };
    const weightsChanged = { ...same, fsrsWeights: modifiedWeights };

    expect(didSchedulingParametersChange(same, onlyLimitsChanged)).toBe(false);
    expect(didSchedulingParametersChange(same, retentionChanged)).toBe(true);
    expect(didSchedulingParametersChange(same, weightsChanged)).toBe(true);

    expect(getRecommendedRescheduleMode(same, retentionChanged)).toBe("memory_state");
    expect(getRecommendedRescheduleMode(same, weightsChanged)).toBe("replay_history");
  });

  test("returns IANA timezone options including UTC", () => {
    const zones = getSupportedTimezoneOptions();
    expect(zones.length).toBeGreaterThan(10);
    expect(zones).toContain("UTC");
  });
});
