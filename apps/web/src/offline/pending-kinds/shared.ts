export const always = () => true;
export const never = () => false;
export const unchanged = <E>(edit: E) => edit;

/** The payload with verified prerequisite receipts as `dependsOn`. */
export function sendDependencies<
  E extends { readonly command: { readonly payload: { readonly dependsOn: readonly string[] } } },
>(edit: E, dependsOn: readonly string[]): E {
  return { ...edit, command: { ...edit.command, payload: { ...edit.command.payload, dependsOn } } };
}

export const unverifiedChange =
  "The Instance cannot verify whether this change ran or can be safely replayed. It remains on this device.";
export const unverifiedReview =
  "The Instance cannot verify whether this Review change ran or can be safely replayed. It remains on this device.";
