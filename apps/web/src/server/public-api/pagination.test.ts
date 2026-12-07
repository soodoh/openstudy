import { describe, expect, test } from "bun:test";
import { type ListQuerySpec, readListQuery } from "./pagination";
import { PublicApiProblem, problemBody } from "./problem";

const SIGNING_KEY = "test-signing-key-0123456789abcdef";

function spec(resource: string): ListQuerySpec<null> {
  return { resource, filterParameters: [], parseFilters: () => null };
}

function context(query: string, collectionId = "collection-a") {
  return {
    request: new Request(`https://study.example.com/api/v1/things${query}`),
    collectionId,
    config: { secrets: { getAppSigningKey: () => SIGNING_KEY } },
  };
}

const rows = [
  { createdAt: 1, id: "a" },
  { createdAt: 1, id: "b" },
];

function firstPageCursor(resource: string): string {
  const query = readListQuery(context("?limit=1"), spec(resource));
  const cursor = query.page(
    rows,
    (row) => row,
    (row) => row.id,
  ).nextCursor;
  if (!cursor) throw new Error("expected a next page");
  return cursor;
}

function readError(run: () => unknown): unknown {
  try {
    run();
  } catch (error) {
    if (error instanceof PublicApiProblem) return problemBody(error);
    throw error;
  }
  throw new Error("expected a problem");
}

describe("readListQuery cursors", () => {
  test("a cursor continues after the last item of the page that issued it", () => {
    const cursor = firstPageCursor("notes");

    const next = readListQuery(context(`?cursor=${cursor}`), spec("notes"));

    expect(next.after).toEqual({ createdAt: 1, id: "a" });
  });

  test("a cursor issued for another resource is rejected like any invalid cursor", () => {
    const cursor = firstPageCursor("notes");

    expect(readError(() => readListQuery(context(`?cursor=${cursor}`), spec("decks")))).toEqual(
      readError(() => readListQuery(context("?cursor=garbage"), spec("decks"))),
    );
    expect(
      readError(() => readListQuery(context(`?cursor=${cursor}`), spec("decks"))),
    ).toMatchObject({ status: 422, code: "validation_failed", errors: [{ parameter: "cursor" }] });
  });

  test("a cursor issued in another Collection is rejected", () => {
    const cursor = firstPageCursor("notes");

    expect(
      readError(() => readListQuery(context(`?cursor=${cursor}`, "collection-b"), spec("notes"))),
    ).toMatchObject({ status: 422, errors: [{ parameter: "cursor" }] });
  });

  test("the last page has no cursor", () => {
    const query = readListQuery(context("?limit=2"), spec("notes"));

    expect(
      query.page(
        rows,
        (row) => row,
        (row) => row.id,
      ),
    ).toEqual({
      items: ["a", "b"],
      nextCursor: null,
    });
  });
});
