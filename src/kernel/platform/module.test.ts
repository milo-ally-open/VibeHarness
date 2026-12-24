import { afterEach, expect, test } from "bun:test";
import { createServer, type Server } from "node:http";
import { configureDesktopBrowserHost, openExternal } from "./module.js";

const servers: Server[] = [];

afterEach(async () => {
  configureDesktopBrowserHost(undefined);
  await Promise.all(servers.splice(0).map((server) => new Promise<void>((resolve) => {
    server.close(() => resolve());
  })));
});

test("opens OAuth URLs through the desktop host after the tool removes its env token", async () => {
  let receivedToken: string | undefined;
  let receivedUrl: string | undefined;
  const server = createServer((request, response) => {
    const tokenHeader = request.headers["x-vibeharness-browser-token"];
    receivedToken = Array.isArray(tokenHeader) ? tokenHeader[0] : tokenHeader;
    let body = "";
    request.on("data", (chunk: Buffer) => { body += chunk.toString("utf8"); });
    request.on("end", () => {
      receivedUrl = (JSON.parse(body) as { url?: string }).url;
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ ok: true }));
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Test desktop host did not bind.");

  configureDesktopBrowserHost({
    baseUrl: `http://127.0.0.1:${address.port}`,
    token: "host-only-token",
  });
  await openExternal("https://auth.openai.com/authorize");

  expect(receivedToken).toBe("host-only-token");
  expect(receivedUrl).toBe("https://auth.openai.com/authorize");
});
