import { useEffect, useState } from "react";
import { protectOfflineEditor } from "./editor-lock";

export function useOfflineEditorLock() {
  const [state, setState] = useState<"opening" | "ready" | "failed">("opening");
  useEffect(() => {
    const controller = new AbortController();
    const closed = Promise.withResolvers<void>();
    void protectOfflineEditor(controller.signal, () => {
      if (!controller.signal.aborted) setState("ready");
      return closed.promise;
    }).catch(() => {
      if (!controller.signal.aborted) setState("failed");
    });
    return () => {
      controller.abort();
      closed.resolve();
    };
  }, []);
  return state;
}
