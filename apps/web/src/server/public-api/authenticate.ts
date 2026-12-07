import type { OpenStudyDatabase } from "@openstudy/db";
import { authenticatePersonalAccessToken } from "../personal-access-tokens";
import type { PublicApiPrincipal } from "./operation";
import { unauthorizedProblem } from "./problem";

// RFC 6750 §2.1: case-insensitive scheme, one or more spaces, then exactly one token.
const BEARER_PATTERN = /^Bearer +([^\s]+)$/i;

/**
 * Resolves the acting PAT from `Authorization: Bearer`. Only that header is read:
 * cookies, query parameters, and other schemes never authenticate `/api/v1`.
 */
export function authenticatePublicApiRequest(
  database: OpenStudyDatabase,
  request: Request,
  now: number,
): PublicApiPrincipal {
  const header = request.headers.get("authorization");
  if (header === null) throw unauthorizedProblem(false);
  const secret = BEARER_PATTERN.exec(header.trim())?.[1];
  const principal = secret ? authenticatePersonalAccessToken(database, secret, now) : null;
  if (!principal) throw unauthorizedProblem(true);
  return principal;
}
