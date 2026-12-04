export interface ReadinessResult {
  readonly ready: boolean;
}

export interface ReadinessProbeTarget {
  checkReadiness(): ReadinessResult;
}

const GLOBAL_RUNTIME_KEY = Symbol.for("openstudy.instanceRuntime");

type GlobalWithRuntime = typeof globalThis & {
  [GLOBAL_RUNTIME_KEY]?: ReadinessProbeTarget;
};

const UNREADY_TARGET: ReadinessProbeTarget = {
  checkReadiness: () => ({ ready: false }),
};

export function getGlobalReadinessTarget(): ReadinessProbeTarget {
  const holder = globalThis as GlobalWithRuntime;
  return holder[GLOBAL_RUNTIME_KEY] ?? UNREADY_TARGET;
}

export function registerGlobalReadinessTarget(target: ReadinessProbeTarget): void {
  const holder = globalThis as GlobalWithRuntime;
  holder[GLOBAL_RUNTIME_KEY] = target;
}
