// Container contract smoke test (#132): runs the shipped image through the reference
// `deploy/compose.yaml` and checks the operator contract. Needs Docker; run it with
// `bun run smoke:container` (set OPENSTUDY_SMOKE_IMAGE to skip the image build).

import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import {
  type CommandResult,
  Deployment,
  type DeploymentOptions,
  ensureSmokeImage,
  generateSecret,
} from "./deployment";

let image = "";
const deployments: Deployment[] = [];

async function deploy(options: Omit<DeploymentOptions, "image"> = {}) {
  const deployment = await Deployment.create({ image, ...options });
  deployments.push(deployment);
  return deployment;
}

beforeAll(async () => {
  image = await ensureSmokeImage();
});

afterEach(async () => {
  for (const deployment of deployments.splice(0)) {
    await deployment.down();
  }
});

function expectNoSecretValues(output: string, deployment: Deployment): void {
  for (const value of Object.values(deployment.secretValues)) {
    expect(output).not.toContain(value);
  }
}

describe("reference Compose deployment", () => {
  test("serves liveness and readiness as non-root 1000:1000 on a named volume", async () => {
    const deployment = await deploy();
    await deployment.up();

    const live = await deployment.waitForProbe("/health/live");
    expect(live.headers.get("cache-control")).toBe("no-store");
    expect(await live.json()).toEqual({ status: "ok" });

    const ready = await deployment.waitForProbe("/health/ready");
    expect(await ready.json()).toEqual({ status: "ok" });

    // PID 1 is the server itself (exec-form CMD), so its credentials are the runtime's.
    const status = await deployment.exec(["cat", "/proc/1/status"]);
    expect(status).toMatch(/^Uid:\s+1000\s+1000\s+1000\s+1000$/m);
    expect(status).toMatch(/^Gid:\s+1000\s+1000\s+1000\s+1000$/m);
    expect(await deployment.exec(["cat", "/proc/1/cmdline"])).toContain(
      "apps/web/scripts/start.ts",
    );

    expect(
      (await deployment.exec(["stat", "-c", "%u:%g", "/data", "/data/openstudy.db"])).trim(),
    ).toBe("1000:1000\n1000:1000");

    const secretMounts = (await deployment.exec(["cat", "/proc/self/mounts"]))
      .split("\n")
      .filter((line) => line.split(" ")[1]?.startsWith("/run/secrets/"));
    expect(secretMounts.map((line) => line.split(" ")[1]).toSorted()).toEqual([
      "/run/secrets/app_signing_key",
      "/run/secrets/better_auth_secret",
    ]);
    for (const line of secretMounts) {
      expect(line.split(" ")[3]?.split(",")).toContain("ro");
    }

    const logs = await deployment.logs();
    expect(logs).toContain("[openstudy] Instance ready");
    expectNoSecretValues(logs, deployment);
  });
});

describe("fail-closed startup", () => {
  function expectAbortedStartup(result: CommandResult, deployment: Deployment, lines: string[]) {
    const output = `${result.stdout}${result.stderr}`;
    expect(result.exitCode).toBe(1);
    expect(output).toContain("[openstudy] Startup aborted (fail-closed)");
    for (const line of lines) {
      expect(output).toContain(line);
    }
    expect(output).not.toContain("Instance ready");
    expectNoSecretValues(output, deployment);
  }

  test("refuses to start when a required secret file is missing", async () => {
    const deployment = await deploy({
      // The operator forgot to list app_signing_key under the service's secrets.
      override: () =>
        ["services:", "  openstudy:", "    secrets: !override", "      - better_auth_secret"].join(
          "\n",
        ),
    });

    expectAbortedStartup(await deployment.run(), deployment, [
      "- OPENSTUDY_APP_SIGNING_KEY_FILE: Secret file is missing or cannot be accessed by the runtime UID/GID.",
    ]);
  });

  test("refuses to start when a secret file is not readable by UID 1000", async () => {
    // Left owned by root after creation: the commonest permissions mistake.
    const deployment = await deploy({
      secrets: { app_signing_key: { content: generateSecret(), uid: 0, gid: 0, mode: "0400" } },
    });

    expectAbortedStartup(await deployment.run(), deployment, [
      "- OPENSTUDY_APP_SIGNING_KEY_FILE: Secret file could not be read by the runtime UID/GID.",
    ]);
  });

  test("refuses to start when a secret file holds an invalid value", async () => {
    const deployment = await deploy({
      secrets: {
        better_auth_secret: { content: "Sh0rt-s3cret", uid: 1000, gid: 1000, mode: "0400" },
      },
    });

    expectAbortedStartup(await deployment.run(), deployment, [
      "- OPENSTUDY_BETTER_AUTH_SECRET_FILE: Secret value is too short (minimum 32 characters required).",
    ]);
  });

  test("refuses a bind-mounted data directory that UID 1000 cannot write, without repairing it", async () => {
    // Created by root and never chowned to 1000:1000, as `mkdir` on the host leaves it.
    const deployment = await deploy({
      directories: { data: { uid: 0, gid: 0, mode: "0755" } },
      // Compose merges volumes by target, so this bind mount replaces the named volume.
      override: (stagePath) =>
        [
          "services:",
          "  openstudy:",
          "    volumes:",
          "      - type: bind",
          `        source: ${stagePath}/data`,
          "        target: /data",
        ].join("\n"),
    });

    expectAbortedStartup(await deployment.run(), deployment, [
      'Local data directory "/data" is not writable by the OpenStudy runtime process (EACCES). Pre-create and chown the bind mount or volume before startup.',
    ]);
    expect(await deployment.inspectStaged("data")).toEqual({ owner: "0:0:755", entries: [] });
  });

  test("refuses to serve a fresh volume whose schema was never migrated", async () => {
    const deployment = await deploy();

    expectAbortedStartup(await deployment.run(["--env", "AUTO_MIGRATE=false"]), deployment, [
      "Database schema has not been initialized. Start with AUTO_MIGRATE=true or run offline `bun run db:migrate` first.",
    ]);
  });
});
