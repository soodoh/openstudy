import type { OfflineReplicaView } from "./replica";

export function OfflineSyncStatus({ replica }: { readonly replica: OfflineReplicaView }) {
  const { pending, verified, needsReseed } = replica.sync;
  if (!pending && !verified && !needsReseed) return null;
  return (
    <div className="space-y-2 text-sm">
      {pending ? <p role="status">Saved on device · Not yet verified on Instance</p> : null}
      {pending?.held ? <p role="alert">Needs resolution. {pending.held}</p> : null}
      {needsReseed ? (
        <p role="alert">
          The offline Collection needs a new snapshot.{" "}
          {pending
            ? "Your Pending Change remains on this device."
            : "Remove the offline Collection and download it again."}
        </p>
      ) : null}
      {pending && (pending.held || needsReseed) && replica.localField ? (
        <p className="whitespace-pre-wrap break-words">
          {replica.localField.fieldName}: {replica.localField.value}
        </p>
      ) : null}
      {verified && !pending ? <p role="status">Verified on Instance</p> : null}
    </div>
  );
}
