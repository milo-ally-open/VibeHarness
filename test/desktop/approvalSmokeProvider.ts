import QRCode from "qrcode";

/** Local Responses fixture used only by the isolated Electron smoke test. */
export function startApprovalSmokeProvider() {
  return Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === "/qr.png") {
        return new Response(await QRCode.toDataURL("https://example.com/smoke-payment")
          .then((data) => Buffer.from(data.split(",")[1]!, "base64")), {
          headers: { "content-type": "image/png" },
        });
      }
      if (url.pathname === "/payment") return new Response("<p>Payment link fixture</p>", {
        headers: { "content-type": "text/html" },
      });
      if (!url.pathname.endsWith("/responses")) {
        return Response.json({ error: "Not found" }, { status: 404 });
      }
      const body = await request.json() as { input?: Array<Record<string, unknown>> };
      const input = body.input ?? [];
      const last = input.at(-1);
      const lastUser = [...input].reverse().find((item) => item.role === "user");
      const prompt = String(lastUser?.content ?? "");
      const previousCall = last?.type === "function_call_output"
        ? input.find((entry) => entry.type === "function_call" && entry.call_id === last.call_id)?.name
        : undefined;
      const action = (
        prompt.includes("SMOKE_MEDIA_TOOL")
          ? { name: "read", args: { path: "media-fixture.png", modality: "image" } }
          : prompt.includes("SMOKE_MEMORY")
          ? { name: "memory_write", args: { scope: "user", name: "smoke-memory", description: "Smoke test", content: "Smoke memory" } }
          : prompt.includes("SMOKE_WAIT")
          ? { name: "ask_user", args: { question: "Smoke test waiting for input" } }
          : prompt.includes("SMOKE_DELEGATE")
          ? { name: "task", args: { task: "SMOKE_WRITE_CHILD" } }
          : prompt.includes("SMOKE_CHILD_INHERIT")
            ? { name: "write", args: { path: "child-inherit.txt", content: "approved" } }
          : prompt.includes("SMOKE_CHILD_OVERRIDE")
            ? { name: "write", args: { path: "child-override.txt", content: "approved" } }
          : prompt.includes("SMOKE_CHILD_RESET")
            ? { name: "write", args: { path: "child-reset.txt", content: "approved" } }
          : prompt.includes("SMOKE_WRITE_CHILD_DENIED")
            ? { name: "write", args: { path: "child-denied.txt", content: "denied" } }
          : prompt.includes("SMOKE_WRITE_CHILD_FOLLOWUP")
            ? { name: "write", args: { path: "child-followup.txt", content: "approved" } }
          : prompt.includes("SMOKE_WRITE_CHILD")
            ? { name: "write", args: { path: "child-approval.txt", content: "approved" } }
            : prompt.includes("SMOKE_WRITE_PARENT")
              ? { name: "write", args: { path: "parent-approval.txt", content: "approved" } }
              : undefined
      );
      const call = !action ? undefined
        : last?.type !== "function_call_output" ? { name: "admit", args: { tier: "T0", taskShape: "Smoke test" } }
        : previousCall === "admit" ? action : undefined;
      const id = crypto.randomUUID();
      const item = call && {
        type: "function_call", id, call_id: id, name: call.name,
        arguments: JSON.stringify(call.args),
      };
      const events = item ? [
        { type: "response.output_item.added", item },
        { type: "response.output_item.done", item },
        { type: "response.completed", response: {} },
      ] : [
        { type: "response.output_text.delta", delta: prompt.includes("SMOKE_MEDIA_TOOL") ? "Tool result received." : prompt.includes("SMOKE_MEDIA")
          ? `[打开付款二维码](${url.origin}/qr.png)\n\n[打开付款二维码](${url.origin}/payment)\n\n[商品图片](${url.origin}/product.png)\n\n[Original Link · preview image](${url.origin}/product.png)\n\n[![Original Link](${url.origin}/product.png)](${url.origin}/product.png)`
          : "Smoke test complete." },
        { type: "response.completed", response: { usage: { input_tokens: 20, output_tokens: 8 } } },
      ];
      return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("")
        + "data: [DONE]\n\n", { headers: { "content-type": "text/event-stream" } });
    },
  });
}
