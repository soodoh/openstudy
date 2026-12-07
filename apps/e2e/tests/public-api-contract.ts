import { type APIResponse, expect, request as playwrightRequest } from "@playwright/test";
import {
  createOpenApiContract,
  type OpenApiContract,
} from "openstudy/test-helpers/openapi-contract";

type Multipart = Record<string, { name: string; mimeType: string; buffer: Buffer }>;

export interface PublicApiCallOptions {
  readonly headers?: Record<string, string>;
  readonly data?: unknown;
  readonly multipart?: Multipart;
}

/** An `/api/v1` response whose status, headers, and body matched the served document. */
export interface CheckedResponse {
  readonly status: number;
  readonly headers: Record<string, string>;
  readonly text: string;
  json<T = Record<string, unknown>>(): T;
}

/**
 * A Bearer-only `/api/v1` client. Every response is checked against the OpenAPI document
 * the running app serves, so a test fails on any undocumented status, header, or body.
 */
export interface PublicApiClient {
  get(path: string, options?: PublicApiCallOptions): Promise<CheckedResponse>;
  post(path: string, options?: PublicApiCallOptions): Promise<CheckedResponse>;
  patch(path: string, options?: PublicApiCallOptions): Promise<CheckedResponse>;
  delete(path: string, options?: PublicApiCallOptions): Promise<CheckedResponse>;
  dispose(): Promise<void>;
}

/** Fetches the served `/api/v1/openapi.json` anonymously and checks that response too. */
export async function loadServedContract(origin: string): Promise<OpenApiContract> {
  const anonymous = await playwrightRequest.newContext({
    baseURL: origin,
    ignoreHTTPSErrors: true,
  });
  try {
    const response = await anonymous.get("/api/v1/openapi.json");
    expect(response.status()).toBe(200);
    const text = await response.text();
    const contract = createOpenApiContract(JSON.parse(text));
    expectMatchesContract(contract, "GET", "/openapi.json", response, text);
    return contract;
  } finally {
    await anonymous.dispose();
  }
}

export async function createPublicApiClient(
  origin: string,
  secret: string,
  contract: OpenApiContract,
): Promise<PublicApiClient> {
  // A fresh context: it never carries browser session cookies.
  const context = await playwrightRequest.newContext({
    baseURL: origin,
    ignoreHTTPSErrors: true,
    extraHTTPHeaders: { authorization: `Bearer ${secret}` },
  });

  const call =
    (method: "GET" | "POST" | "PATCH" | "DELETE") =>
    async (path: string, options: PublicApiCallOptions = {}): Promise<CheckedResponse> => {
      const response = await context.fetch(`/api/v1${path}`, {
        method,
        headers: options.headers,
        data: options.data,
        multipart: options.multipart,
      });
      const text = await response.text();
      expectMatchesContract(contract, method, path, response, text);
      const headers = response.headers();
      return {
        status: response.status(),
        headers,
        text,
        json: <T>() => JSON.parse(text) as T,
      };
    };

  return {
    get: call("GET"),
    post: call("POST"),
    patch: call("PATCH"),
    delete: call("DELETE"),
    dispose: () => context.dispose(),
  };
}

function expectMatchesContract(
  contract: OpenApiContract,
  method: string,
  path: string,
  response: APIResponse,
  body: string,
): void {
  const headers = new Headers();
  for (const { name, value } of response.headersArray()) headers.append(name, value);
  const violations = contract.checkExchange({
    method,
    path,
    status: response.status(),
    headers,
    body,
  });
  expect(violations, `${method} /api/v1${path} → ${response.status()} matches OpenAPI`).toEqual([]);
}
