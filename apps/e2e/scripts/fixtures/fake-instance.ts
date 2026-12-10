// Stand-in for the built Instance in the harness's own tests: binds HOST:PORT like
// `apps/web/scripts/start.ts` and answers `/health/ready`, or fails on demand.
const failure = process.env.FAKE_INSTANCE_FAILURE;
if (failure) {
  console.error(failure);
  process.exit(1);
}

Bun.serve({
  hostname: process.env.HOST ?? "127.0.0.1",
  port: Number(process.env.PORT),
  fetch(request) {
    const { pathname } = new URL(request.url);
    return pathname === "/health/ready"
      ? new Response("ok")
      : new Response(`port ${process.env.PORT}`);
  },
});
