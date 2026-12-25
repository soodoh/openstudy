import { describe, expect, test } from "bun:test";
import {
  type CommandResult,
  isRemoteDockerHost,
  migrationsApplied,
  sendHttpRequest,
} from "./deployment";
import { buildProxyCurlCommand, CANONICAL_HOST, REMOTE_CA_PATH } from "./proxy-client";

const ready = (count: number) =>
  `[openstudy] Instance ready (origin=https://openstudy.smoke.invalid, auth=local, auto_migrate=true, migrations_applied=${count}).\nListening on: http://localhost:3000/\n`;

describe("migrationsApplied", () => {
  test("is 0 for a start that left the schema alone", () => {
    expect(migrationsApplied(ready(0))).toBe(0);
  });

  test("counts the migrations a start applied", () => {
    expect(migrationsApplied(ready(12))).toBe(12);
  });

  test("fails when the logs show no ready Instance, rather than reading that as 0", () => {
    expect(() => migrationsApplied("[openstudy] Startup aborted (fail-closed):\n")).toThrow(
      "Startup aborted",
    );
  });
});

describe("isRemoteDockerHost", () => {
  test.each([
    [undefined],
    [""],
    ["   "],
    ["unix:///var/run/docker.sock"],
    ["UNIX:///Users/dev/.colima/default/docker.sock"],
    ["npipe:////./pipe/docker_engine"],
    ["fd://"],
  ])("treats local DOCKER_HOST %j as local", (dockerHost) => {
    expect(isRemoteDockerHost(dockerHost)).toBe(false);
  });

  test.each([
    ["tcp://t3code-dind-internal:2376"],
    ["TCP://127.0.0.1:2375"],
    ["ssh://user@docker.example.test"],
    ["http://docker.example.test:2375"],
    ["https://docker.example.test:2376"],
  ])("treats remote DOCKER_HOST %j as remote", (dockerHost) => {
    expect(isRemoteDockerHost(dockerHost)).toBe(true);
  });
});

describe("sendHttpRequest", () => {
  test("uses host fetch directly when DOCKER_HOST is local", async () => {
    let calledUrl: string | URL | Request | undefined;
    let calledInit: RequestInit | undefined;
    let ranCommand = false;
    const expected = new Response(JSON.stringify({ status: "ok" }), {
      status: 200,
      headers: { "cache-control": "no-store" },
    });

    const response = await sendHttpRequest(
      "http://127.0.0.1:32768/health/live",
      {
        method: "POST",
        headers: { origin: "https://openstudy.smoke.invalid", authorization: "Bearer secret-pat" },
        body: '{"hello":"world"}',
        redirect: "manual",
        timeoutMs: 2_000,
      },
      { dockerHost: "unix:///var/run/docker.sock", image: "openstudy-smoke:test" },
      {
        fetch: async (url, init) => {
          calledUrl = url;
          calledInit = init;
          return expected;
        },
        runCommand: async (): Promise<CommandResult> => {
          ranCommand = true;
          throw new Error("should not run docker");
        },
      },
    );

    expect(ranCommand).toBe(false);
    expect(calledUrl).toBe("http://127.0.0.1:32768/health/live");
    expect(calledInit?.method).toBe("POST");
    expect(calledInit?.headers).toEqual({
      origin: "https://openstudy.smoke.invalid",
      authorization: "Bearer secret-pat",
    });
    expect(calledInit?.body).toBe('{"hello":"world"}');
    expect(calledInit?.redirect).toBe("manual");
    expect(calledInit?.signal).toBeInstanceOf(AbortSignal);
    expect(response).toBe(expected);
  });

  test("routes through a daemon-side --network host Bun container with stdin payload when DOCKER_HOST is remote", async () => {
    let calledFetch = false;
    let capturedCmd: readonly string[] = [];
    let capturedOptions: Parameters<typeof import("./deployment").runCommand>[1];

    const payload = JSON.stringify({
      status: 201,
      statusText: "Created",
      headers: [
        ["content-type", "application/json"],
        ["set-cookie", "a=1; HttpOnly; Path=/"],
        ["set-cookie", "b=2; Secure; Path=/"],
      ],
      body: Buffer.from('{"ok":true}').toString("base64"),
    });
    const env = { DOCKER_HOST: "tcp://t3code-dind-internal:2376", CUSTOM: "1" };

    const response = await sendHttpRequest(
      "http://127.0.0.1:41234/api/auth/sign-in/email",
      {
        method: "POST",
        headers: {
          origin: "https://openstudy.smoke.invalid",
          authorization: "Bearer super-secret-pat",
          cookie: "session=secret-cookie",
          "content-type": "application/json",
        },
        body: '{"password":"super-secret-password"}',
        redirect: "manual",
        timeoutMs: 2_000,
      },
      { dockerHost: env.DOCKER_HOST, image: "openstudy-smoke:test", env },
      {
        fetch: async () => {
          calledFetch = true;
          throw new Error("should not call host fetch");
        },
        runCommand: async (cmd, options) => {
          capturedCmd = cmd;
          capturedOptions = options;
          return { exitCode: 0, stdout: payload, stderr: "" };
        },
      },
    );

    expect(calledFetch).toBe(false);
    expect(capturedCmd.slice(0, 9)).toEqual([
      "docker",
      "run",
      "--rm",
      "--interactive",
      "--network",
      "host",
      "--entrypoint",
      "bun",
      "openstudy-smoke:test",
    ]);
    const joinedArgv = capturedCmd.join(" ");
    expect(joinedArgv).not.toContain("super-secret-pat");
    expect(joinedArgv).not.toContain("secret-cookie");
    expect(joinedArgv).not.toContain("super-secret-password");
    expect(joinedArgv).not.toContain("http://127.0.0.1:41234");
    expect(capturedOptions?.env).toBe(env);
    expect(capturedOptions?.timeoutMs).toBe(12_000);
    expect(JSON.parse(capturedOptions?.stdin ?? "")).toEqual({
      url: "http://127.0.0.1:41234/api/auth/sign-in/email",
      method: "POST",
      headers: [
        ["authorization", "Bearer super-secret-pat"],
        ["content-type", "application/json"],
        ["cookie", "session=secret-cookie"],
        ["origin", "https://openstudy.smoke.invalid"],
      ],
      body: '{"password":"super-secret-password"}',
      redirect: "manual",
      timeoutMs: 2_000,
    });
    expect(response.status).toBe(201);
    expect(response.statusText).toBe("Created");
    expect(response.headers.get("content-type")).toBe("application/json");
    expect(response.headers.getSetCookie()).toEqual([
      "a=1; HttpOnly; Path=/",
      "b=2; Secure; Path=/",
    ]);
    expect(await response.json()).toEqual({ ok: true });
  });

  test("strips content-encoding and content-length when a decoded remote response carried content-encoding", async () => {
    const response = await sendHttpRequest(
      "http://127.0.0.1:41234/asset",
      {},
      { dockerHost: "tcp://t3code-dind-internal:2376", image: "openstudy-smoke:test" },
      {
        runCommand: async () => ({
          exitCode: 0,
          stdout: JSON.stringify({
            status: 200,
            statusText: "OK",
            headers: [
              ["content-encoding", "gzip"],
              ["content-length", "4"],
              ["content-type", "text/plain"],
            ],
            body: Buffer.from("decoded-longer-body").toString("base64"),
          }),
          stderr: "",
        }),
      },
    );

    expect(response.headers.get("content-encoding")).toBeNull();
    expect(response.headers.get("content-length")).toBeNull();
    expect(response.headers.get("content-type")).toBe("text/plain");
    expect(await response.text()).toBe("decoded-longer-body");
  });

  test.each([
    [204, "GET"],
    [205, "GET"],
    [304, "GET"],
    [200, "HEAD"],
  ])(
    "constructs a null-body Response for remote status %d and method %s",
    async (status, method) => {
      const response = await sendHttpRequest(
        "http://127.0.0.1:41234/empty",
        { method },
        { dockerHost: "tcp://t3code-dind-internal:2376", image: "openstudy-smoke:test" },
        {
          runCommand: async () => ({
            exitCode: 0,
            stdout: JSON.stringify({ status, statusText: "", headers: [], body: "" }),
            stderr: "",
          }),
        },
      );

      expect(response.status).toBe(status);
      expect(response.body).toBeNull();
    },
  );

  test("throws stderr details when the remote helper exits non-zero", async () => {
    await expect(
      sendHttpRequest(
        "http://127.0.0.1:41234/health/live",
        {},
        { dockerHost: "tcp://t3code-dind-internal:2376", image: "openstudy-smoke:test" },
        {
          runCommand: async () => ({
            exitCode: 1,
            stdout: "",
            stderr: "Unable to connect. Is the computer able to access the url?",
          }),
        },
      ),
    ).rejects.toThrow("Unable to connect");
  });
});

describe("buildProxyCurlCommand", () => {
  const target = {
    proxyImage: "caddy:2.11",
    httpAddress: "127.0.0.1:38080",
    httpsAddress: "127.0.0.1:38443",
  };

  test("runs curl directly on the test host when DOCKER_HOST is local", () => {
    const command = buildProxyCurlCommand(
      "/api/auth/sign-in/email",
      {
        method: "POST",
        headers: { host: "evil.smoke.invalid", cookie: "openstudy-smoke=1" },
        body: '{"email":"nobody@example.com"}',
      },
      { ...target, isRemote: false, caFile: "/tmp/client/caddy-root.crt" },
    );

    expect(command.stdin).toBeUndefined();
    expect(command.cmd).toEqual([
      "curl",
      "--silent",
      "--show-error",
      "--include",
      "--max-time",
      "15",
      "--cacert",
      "/tmp/client/caddy-root.crt",
      "--resolve",
      `${CANONICAL_HOST}:38443:127.0.0.1`,
      "--request",
      "POST",
      "--header",
      "host: evil.smoke.invalid",
      "--header",
      "cookie: openstudy-smoke=1",
      "--data-raw",
      '{"email":"nobody@example.com"}',
      `https://${CANONICAL_HOST}:38443/api/auth/sign-in/email`,
    ]);
  });

  test("routes curl through a daemon-side --network host Caddy container with escaped stdin config when DOCKER_HOST is remote", () => {
    const command = buildProxyCurlCommand(
      "/app/study?deck=1",
      {
        scheme: "http",
        hostname: "evil.smoke.invalid",
        method: "POST",
        headers: {
          cookie: "session=secret-cookie",
          "x-weird": 'a"b\\c\nd\re\tf\vg',
        },
        body: '{"password":"secret-password","note":"line1\\nline2"}',
      },
      { ...target, isRemote: true, caFile: "/tmp/openstudy-smoke/proj/caddy-root.crt" },
    );

    expect(command.cmd).toEqual([
      "docker",
      "run",
      "--rm",
      "--interactive",
      "--network",
      "host",
      "--volume",
      `/tmp/openstudy-smoke/proj/caddy-root.crt:${REMOTE_CA_PATH}:ro`,
      "--entrypoint",
      "curl",
      "caddy:2.11",
      "--silent",
      "--show-error",
      "--include",
      "--max-time",
      "15",
      "--config",
      "-",
    ]);
    const joinedArgv = command.cmd.join(" ");
    expect(joinedArgv).not.toContain("secret-cookie");
    expect(joinedArgv).not.toContain("secret-password");
    expect(joinedArgv).not.toContain("evil.smoke.invalid");
    expect(joinedArgv).not.toContain("38080");
    expect(command.stdin).toBe(
      [
        `cacert = "${REMOTE_CA_PATH}"`,
        'resolve = "evil.smoke.invalid:38080:127.0.0.1"',
        'request = "POST"',
        'header = "cookie: session=secret-cookie"',
        'header = "x-weird: a\\"b\\\\c\\nd\\re\\tf\\vg"',
        'data-raw = "{\\"password\\":\\"secret-password\\",\\"note\\":\\"line1\\\\nline2\\"}"',
        'url = "http://evil.smoke.invalid:38080/app/study?deck=1"',
        "",
      ].join("\n"),
    );
  });

  test("preserves an empty-string body as data-raw when remote", () => {
    const command = buildProxyCurlCommand(
      "/empty",
      { method: "POST", body: "" },
      { ...target, isRemote: true, caFile: "/tmp/openstudy-smoke/proj/caddy-root.crt" },
    );

    expect(command.stdin).toContain('data-raw = ""\n');
  });
});
