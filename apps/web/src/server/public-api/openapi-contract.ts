/**
 * Test-only checker that keeps the `/api/v1` OpenAPI document honest: recorded
 * responses must match their documented operation, and every served operation must be
 * documented. Uses dev dependencies (Ajv); never import it from runtime code.
 */
import Ajv2020, { type ErrorObject, type ValidateFunction } from "ajv/dist/2020";
import addFormats from "ajv-formats";
import type {
  OpenApiDocument,
  OpenApiHeader,
  OpenApiOperation,
  OpenApiPathItem,
  OpenApiReference,
  OpenApiResponse,
} from "./openapi-types";

/** One recorded `/api/v1` request and response. `path` is relative to `/api/v1`. */
export interface PublicApiExchange {
  readonly method: string;
  readonly path: string;
  readonly status: number;
  readonly headers: Headers;
  readonly body: string;
}

/** The parts of a served operation the coverage check compares with the document. */
export interface ServedOperation {
  readonly operationId: string;
  readonly method: string;
  readonly path: string;
  readonly authentication?: string;
  readonly requiredScopes?: readonly string[];
}

export interface OpenApiContract {
  /** Violations for one exchange; empty when it matches its documented operation. */
  checkExchange(exchange: PublicApiExchange): string[];
  /** Served operations missing from the document, documented ones not served, and mismatches. */
  checkOperationCoverage(operations: readonly ServedOperation[]): string[];
  /** Response examples in the document that do not match their own schema. */
  checkDocumentExamples(): string[];
}

const DOCUMENT_ID = "urn:openstudy:openapi";
const METHODS = ["get", "post", "patch", "delete"] as const;

/** Records an exchange from an `/api/v1` request and its response (reads a clone of the body). */
export async function recordPublicApiExchange(
  request: Request,
  response: Response,
): Promise<PublicApiExchange> {
  const url = new URL(request.url);
  return {
    method: request.method,
    path: `${url.pathname.replace(/^\/api\/v1/, "")}${url.search}`,
    status: response.status,
    headers: response.headers,
    body: await response.clone().text(),
  };
}

function pointer(...segments: readonly string[]): string {
  return segments
    .map((segment) => `/${encodeURIComponent(segment.replaceAll("~", "~0").replaceAll("/", "~1"))}`)
    .join("");
}

function formatErrors(where: string, errors: readonly ErrorObject[] | null | undefined): string[] {
  return (errors ?? []).map((error) => {
    const extra =
      "additionalProperty" in error.params ? ` (${String(error.params.additionalProperty)})` : "";
    return `${where}${error.instancePath || ""}: ${error.message ?? error.keyword}${extra}`;
  });
}

function isJsonMediaType(mediaType: string): boolean {
  return mediaType === "application/json" || mediaType.endsWith("+json");
}

function pathParams(template: string): string[] {
  return [...template.matchAll(/\{([^}]+)\}/g)].map((match) => match[1] ?? "");
}

function matchTemplate(template: string, path: string): boolean {
  const segments = template.split("/").slice(1);
  const parts = path.split("/").slice(1);
  if (segments.length !== parts.length) return false;
  return segments.every((segment, index) => {
    const part = parts[index] ?? "";
    return /^\{[^}]+\}$/.test(segment) ? part !== "" : segment === part;
  });
}

export function createOpenApiContract(document: OpenApiDocument): OpenApiContract {
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  addFormats(ajv);
  ajv.addSchema({ ...document, $id: DOCUMENT_ID });
  const validators = new Map<string, ValidateFunction>();

  function validatorAt(location: string): ValidateFunction {
    let validate = validators.get(location);
    if (!validate) {
      validate = ajv.compile({ $ref: `${DOCUMENT_ID}#${location}` });
      validators.set(location, validate);
    }
    return validate;
  }

  function resolveResponse(
    response: OpenApiResponse | OpenApiReference,
    location: string,
  ): { response: OpenApiResponse; location: string } {
    if (!("$ref" in response)) return { response, location };
    const name = response.$ref.replace("#/components/responses/", "");
    const resolved = document.components.responses[name];
    if (!resolved) throw new Error(`Unresolved response reference ${response.$ref}`);
    return { response: resolved, location: pointer("components", "responses", name) };
  }

  function resolveHeader(
    header: OpenApiHeader | OpenApiReference,
    location: string,
  ): { header: OpenApiHeader; location: string } {
    if (!("$ref" in header)) return { header, location };
    const name = header.$ref.replace("#/components/headers/", "");
    const resolved = document.components.headers[name];
    if (!resolved) throw new Error(`Unresolved header reference ${header.$ref}`);
    return { header: resolved, location: pointer("components", "headers", name) };
  }

  function checkResponse(
    exchange: PublicApiExchange,
    documented: OpenApiResponse | OpenApiReference,
    documentedAt: string,
    label: string,
  ): string[] {
    const { response, location } = resolveResponse(documented, documentedAt);
    const violations: string[] = [];

    for (const [name, value] of Object.entries(response.headers ?? {})) {
      const header = resolveHeader(value, `${location}${pointer("headers", name)}`);
      const actual = exchange.headers.get(name);
      if (actual === null) {
        if (header.header.required) violations.push(`${label}: missing required header ${name}`);
        continue;
      }
      const validate = validatorAt(`${header.location}${pointer("schema")}`);
      if (!validate(actual))
        violations.push(...formatErrors(`${label} header ${name}`, validate.errors));
    }

    const mediaType = exchange.headers.get("content-type")?.split(";")[0]?.trim() ?? "";
    if (!response.content) {
      if (exchange.body !== "") violations.push(`${label}: documents no body but one was sent`);
      return violations;
    }
    if (!(mediaType in response.content)) {
      const expected = Object.keys(response.content).join(", ");
      violations.push(
        `${label}: content type ${mediaType || "(none)"} is not documented (${expected})`,
      );
      return violations;
    }
    if (!isJsonMediaType(mediaType)) return violations;
    let body: unknown;
    try {
      body = JSON.parse(exchange.body);
    } catch {
      violations.push(`${label}: body is not valid JSON`);
      return violations;
    }
    const validate = validatorAt(`${location}${pointer("content", mediaType, "schema")}`);
    if (!validate(body)) violations.push(...formatErrors(`${label} body`, validate.errors));
    return violations;
  }

  function checkRouteProblem(
    exchange: PublicApiExchange,
    component: "NotFound" | "MethodNotAllowed",
    status: number,
    label: string,
  ): string[] {
    if (exchange.status !== status) {
      return [`${label}: an unrouted request must return the shared ${status} problem`];
    }
    return checkResponse(
      exchange,
      { $ref: `#/components/responses/${component}` },
      pointer("components", "responses", component),
      label,
    );
  }

  function findTemplate(path: string): string | undefined {
    return Object.keys(document.paths).find((template) => matchTemplate(template, path));
  }

  return {
    checkExchange(exchange) {
      const path = exchange.path.split("?")[0] ?? "";
      const label = `${exchange.method} ${exchange.path} -> ${exchange.status}`;
      const template = findTemplate(path);
      if (!template) return checkRouteProblem(exchange, "NotFound", 404, label);
      const pathItem: OpenApiPathItem = document.paths[template] ?? {};
      const method = exchange.method.toLowerCase();
      const operation = (pathItem as Record<string, OpenApiOperation | undefined>)[method];
      if (!operation) {
        const violations = checkRouteProblem(exchange, "MethodNotAllowed", 405, label);
        const allow = METHODS.filter((candidate) => pathItem[candidate])
          .map((candidate) => candidate.toUpperCase())
          .join(", ");
        const actual = exchange.headers.get("allow");
        if (actual !== null && actual !== allow) {
          violations.push(`${label}: Allow is "${actual}" but ${template} documents "${allow}"`);
        }
        return violations;
      }
      const status = String(exchange.status);
      const range = `${status.charAt(0)}XX`;
      const key = [status, range, "default"].find((candidate) => candidate in operation.responses);
      const documented = key ? operation.responses[key] : undefined;
      if (!key || !documented) {
        return [
          `${label}: status ${status} is not documented for ${method.toUpperCase()} ${template}`,
        ];
      }
      return checkResponse(
        exchange,
        documented,
        pointer("paths", template, method, "responses", key),
        label,
      );
    },

    checkOperationCoverage(operations) {
      const violations: string[] = [];
      const served = new Set<string>();
      for (const operation of operations) {
        const method = operation.method.toLowerCase() as (typeof METHODS)[number];
        const label = `${operation.method} ${operation.path}`;
        served.add(`${method} ${operation.path}`);
        const documented = document.paths[operation.path]?.[method];
        if (!documented) {
          violations.push(`${label} (${operation.operationId}) is served but not documented`);
          continue;
        }
        if (documented.operationId !== operation.operationId) {
          violations.push(
            `${label} is documented as ${documented.operationId}, served as ${operation.operationId}`,
          );
        }
        const declared = (documented.parameters ?? [])
          .filter((parameter) => parameter.in === "path")
          .map((parameter) => parameter.name)
          .sort();
        const expected = pathParams(operation.path).sort();
        if (declared.join(",") !== expected.join(",")) {
          violations.push(
            `${label} declares path parameters [${declared.join(", ")}], template has [${expected.join(", ")}]`,
          );
        }
        const scopes = operation.authentication === "none" ? [] : (operation.requiredScopes ?? []);
        if (documented["x-required-scopes"].join(" ") !== scopes.join(" ")) {
          violations.push(
            `${label} documents scopes [${documented["x-required-scopes"].join(", ")}], requires [${scopes.join(", ")}]`,
          );
        }
      }
      for (const [path, pathItem] of Object.entries(document.paths)) {
        for (const method of METHODS) {
          if (pathItem[method] && !served.has(`${method} ${path}`)) {
            violations.push(`${method.toUpperCase()} ${path} is documented but not served`);
          }
        }
      }
      return violations;
    },

    checkDocumentExamples() {
      const violations: string[] = [];
      const check = (response: OpenApiResponse, location: string, label: string) => {
        for (const [mediaType, media] of Object.entries(response.content ?? {})) {
          for (const [name, example] of Object.entries(media.examples ?? {})) {
            const validate = validatorAt(`${location}${pointer("content", mediaType, "schema")}`);
            if (!validate(example.value)) {
              violations.push(...formatErrors(`${label} example ${name}`, validate.errors));
            }
          }
        }
      };
      for (const [name, response] of Object.entries(document.components.responses)) {
        check(response, pointer("components", "responses", name), `components.responses.${name}`);
      }
      for (const [path, pathItem] of Object.entries(document.paths)) {
        for (const method of METHODS) {
          for (const [status, response] of Object.entries(pathItem[method]?.responses ?? {})) {
            if ("$ref" in response) continue;
            const location = pointer("paths", path, method, "responses", status);
            check(response, location, `${method.toUpperCase()} ${path} ${status}`);
          }
        }
      }
      return violations;
    },
  };
}
