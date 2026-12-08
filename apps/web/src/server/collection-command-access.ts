import { classifyCommand, type DomainCommandResult } from "@openstudy/domain";

/**
 * A DB command is not an HTTP capability: only commands the catalog classifies with the
 * `generic` transport run through the generic Collection endpoint.
 */
export function rejectGenericCollectionCommand(
  commandType: unknown,
): Extract<DomainCommandResult, { ok: false }> | null {
  const classification = classifyCommand(commandType);
  if (!classification) {
    return { ok: false, code: "INVALID_COMMAND", message: "Unknown Collection command type." };
  }
  if (classification.transport !== "generic") {
    return {
      ok: false,
      code: "FORBIDDEN",
      message: "This command is not allowed through the generic Collection endpoint.",
    };
  }
  return null;
}
