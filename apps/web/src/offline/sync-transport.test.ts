import { afterAll, afterEach, expect, spyOn, test } from "bun:test";
import { fetchSyncTransport } from "./sync-transport";

const timeout = spyOn(AbortSignal, "timeout");
const request = spyOn(globalThis, "fetch");

afterEach(() => {
  timeout.mockClear();
  request.mockReset();
});

afterAll(() => {
  timeout.mockRestore();
  request.mockRestore();
});

test("a reseed of a full queue gets time to send its body on a slow uplink", async () => {
  request.mockImplementation((async () => new Response()) as unknown as typeof fetch);
  await fetchSyncTransport.postSnapshot("learner", { pending: [] });
  // About what 400 queued ratings send: 29 seconds at 256 kbit/s.
  await fetchSyncTransport.postSnapshot("learner", { pending: ["x".repeat(928_000)] });
  const [small = 0, full = 0] = timeout.mock.calls.map(([milliseconds]) => milliseconds);
  expect(small).toBeLessThan(15_100);
  expect(full).toBeGreaterThan(15_000 + 29_000);
});
