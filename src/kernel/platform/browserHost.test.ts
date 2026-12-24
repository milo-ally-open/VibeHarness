import { afterEach, expect, test } from "bun:test";
import { createServer, type IncomingMessage, type Server } from "node:http";
import {
  createBrowserHostFromEnv,
  createHttpBrowserHostClient,
} from "./browserHost.js";

const servers: Server[] = [];

async function startHost(
  handler: (request: IncomingMessage, body: string) => {
    readonly status: number;
    readonly body: unknown;
  } | Promise<{ readonly status: number; readonly body: unknown }>,
): Promise<{ readonly baseUrl: string; readonly close: () => Promise<void> }> {
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk: Buffer) => { body += chunk.toString("utf8"); });
    request.on("end", async () => {
      const result = await handler(request, body);
      response.writeHead(result.status, { "content-type": "application/json" });
      response.end(JSON.stringify(result.body));
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Loopback host did not bind.");

  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    }),
  };
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => {
    server.close(() => resolve());
  })));
});

test("accepts only local HTTP browser hosts from environment configuration", () => {
  expect(createBrowserHostFromEnv({})).toBeUndefined();
  expect(createBrowserHostFromEnv({ VIBEHARNESS_BROWSER_HOST: "http://10.0.0.5:1234" }))
    .toBeUndefined();
  expect(createBrowserHostFromEnv({ VIBEHARNESS_BROWSER_HOST: "ftp://127.0.0.1:1234" }))
    .toBeUndefined();
  expect(createBrowserHostFromEnv({ VIBEHARNESS_BROWSER_HOST: "http://user:pass@localhost" }))
    .toBeUndefined();
  expect(createBrowserHostFromEnv({ VIBEHARNESS_BROWSER_HOST: "http://localhost:1234" }))
    .toBeDefined();
  expect(createBrowserHostFromEnv({ VIBEHARNESS_BROWSER_HOST: "http://[::1]:1234" }))
    .toBeDefined();
});

test("posts a typed browser command with the private host token", async () => {
  let receivedToken: string | undefined;
  let receivedBody = "";
  const host = await startHost((request, body) => {
    receivedToken = request.headers["x-vibeharness-browser-token"] as string | undefined;
    receivedBody = body;
    return { status: 200, body: { ok: true, url: "http://localhost:4173", title: "Demo" } };
  });

  try {
    const client = createHttpBrowserHostClient({ baseUrl: host.baseUrl, token: "secret" });
    const result = await client.execute({ op: "navigate", url: "http://localhost:4173" });

    expect(result).toMatchObject({ ok: true, title: "Demo" });
    expect(receivedToken).toBe("secret");
    expect(JSON.parse(receivedBody)).toEqual({
      op: "navigate",
      url: "http://localhost:4173",
    });
  } finally {
    await host.close();
  }
});

test("rejects remote browser host URLs and invalid response envelopes", async () => {
  expect(() => createHttpBrowserHostClient({ baseUrl: "http://example.com" }))
    .toThrow("loopback");
  const host = await startHost(() => ({ status: 200, body: { title: "missing ok" } }));

  try {
    const result = await createHttpBrowserHostClient({ baseUrl: host.baseUrl })
      .execute({ op: "snapshot" });
    expect(result).toEqual({ ok: false, error: "Browser host returned invalid JSON." });
  } finally {
    await host.close();
  }
});

test("maps host errors, caller cancellation, and timeouts", async () => {
  const host = await startHost(async () => {
    await new Promise((resolve) => setTimeout(resolve, 150));
    return { status: 401, body: { ok: false, error: "invalid token" } };
  });

  try {
    const client = createHttpBrowserHostClient({ baseUrl: host.baseUrl, timeoutMs: 20 });
    const timedOut = await client.execute({ op: "snapshot" });
    expect(timedOut.ok).toBe(false);
    expect(timedOut.error).toContain("Browser host request failed");

    const controller = new AbortController();
    const pending = createHttpBrowserHostClient({ baseUrl: host.baseUrl })
      .execute({ op: "snapshot" }, controller.signal);
    controller.abort();
    expect(await pending).toEqual({ ok: false, error: "aborted" });
  } finally {
    await host.close();
  }
});
