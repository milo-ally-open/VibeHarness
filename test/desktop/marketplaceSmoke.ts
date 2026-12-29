type DesktopEvaluator = { evaluate<T>(expression: string): Promise<T> };

/** Exercise the marketplace through the actual renderer in an isolated profile. */
export async function smokeMarketplace(desktop: DesktopEvaluator) {
  const wait = async (expression: string) => {
    for (let i = 0; i < 100; i++) {
      if (await desktop.evaluate<boolean>(expression)) return;
      await Bun.sleep(250);
    }
    throw new Error(`Marketplace timed out: ${expression}`);
  };
  const click = async (expression: string) => {
    await wait(`Boolean(${expression})`);
    await desktop.evaluate(`(${expression}).click()`);
  };
  const button = (scope: string, text: string) =>
    `[...document.querySelectorAll(${JSON.stringify(scope)})].find(x => x.textContent.trim() === ${JSON.stringify(text)})`;
  const fill = async (selector: string, value: string) => {
    await desktop.evaluate(`(() => { const t = document.querySelector(${JSON.stringify(selector)}); const p = t instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(p, 'value').set.call(t, ${JSON.stringify(value)}); t.dispatchEvent(new Event('input', {bubbles:true})); })()`);
  };
  const mcp = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    async fetch(request) {
      if (request.method !== "POST") return new Response(null, { status: 405 });
      const body = await request.json() as { id?: number; method: string; params?: { protocolVersion?: string } };
      if (body.id === undefined) return new Response(null, { status: 202 });
      const result = body.method === "initialize"
        ? { protocolVersion: body.params?.protocolVersion ?? "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "smoke", version: "1.0.0" } }
        : body.method === "tools/list" ? { tools: [] } : {};
      return Response.json({ jsonrpc: "2.0", id: body.id, result });
    },
  });
  try {
    await click(`document.querySelector('.mc-rail button[aria-label="插件"]')`);
    await click(button(".mc-plugin-sources button", "官方"));
    await click(`document.querySelector('.mc-market-plugin-card[aria-label*="Todo 清单"]')`);
    await click(button(".mc-plugin-detail button", "安装插件"));
    await wait(`Boolean(document.querySelector('.mc-plugin-detail input[type="checkbox"]'))`);
    await click(`document.querySelector('.mc-plugin-detail input[type="checkbox"]')`);
    await wait(`document.querySelector('.mc-plugin-detail input[type="checkbox"]')?.checked === false`);
    await click(`document.querySelector('.mc-plugin-detail input[type="checkbox"]')`);
    await click(`document.querySelector('.git-confirm-dialog .btn-primary')`);
    await wait(`document.querySelector('.mc-plugin-detail input[type="checkbox"]')?.checked === true`);

    await click(button(".mc-plugin-nav__item", "技能"));
    await wait(`Boolean(document.querySelector('.mc-market-card'))`);
    const scrollResult = await desktop.evaluate<boolean>(`(() => {
      const cards = [...document.querySelectorAll('.mc-market-card')];
      const last = cards.at(-1);
      if (!last) return false;
      last.scrollIntoView({ block: 'center' });
      const bounds = last.getBoundingClientRect();
      const visible = bounds.bottom > 0 && bounds.top < window.innerHeight;
      cards[0].scrollIntoView({ block: 'start' });
      return visible;
    })()`);
    if (!scrollResult) throw new Error("The marketplace skill list could not scroll to its last item.");
    const install = `.mc-market-card button`;
    const firstInstall = `[...document.querySelectorAll(${JSON.stringify(install)})].find(x => x.textContent.trim() === '安装' && !x.disabled)`;
    await click(firstInstall);
    await wait(`Boolean(document.querySelector('.mc-market-card__installed'))`);

    await click(button(".mc-plugin-nav__item", "MCP"));
    await click(button(".mc-plugin-sources button", "我的"));
    await click(button(".mc-plugin-view__actions button", "添加 MCP"));
    await wait(`Boolean(document.querySelector('dialog[open].mc-manual-mcp-dialog'))`);
    await fill('.mc-manual-mcp-dialog input', "smoke-mcp");
    await click(button('.mc-manual-mcp-dialog [role="tab"]', "远程 HTTP"));
    await fill('.mc-manual-mcp-dialog input[type="url"]', mcp.url.toString());
    await click(`document.querySelector('.mc-manual-mcp-dialog button[type="submit"]')`);
    await wait(`!document.querySelector('dialog[open].mc-manual-mcp-dialog')`);
    const card = `[...document.querySelectorAll('.mc-market-card')].find(x => x.textContent.includes('smoke-mcp'))`;
    await wait(`Boolean(${card})`);
    const cardButton = (label: string) => `[...(${card}).querySelectorAll('button')].find(x => x.textContent.trim() === ${JSON.stringify(label)})`;
    await click(cardButton("停用"));
    await wait(`Boolean(${cardButton("启用")})`);
    await click(cardButton("启用"));
    await wait(`Boolean(${cardButton("停用")})`);
    await click(`[...(${card}).querySelectorAll('button')].find(x => x.textContent.trim() === '移除')`);
    await wait(`Boolean(document.querySelector('.git-confirm-dialog[role="alertdialog"] .btn-danger'))`);
    await click(`document.querySelector('.git-confirm-dialog .btn-quiet')`);
    await wait(`!document.querySelector('.git-confirm-dialog') && Boolean(${card})`);
    await click(`[...(${card}).querySelectorAll('button')].find(x => x.textContent.trim() === '移除')`);
    await click(`document.querySelector('.git-confirm-dialog .btn-danger')`);
    await wait(`!(${card})`);
    console.log("Electron marketplace plugin, skill and MCP lifecycle passed.");
  } finally {
    mcp.stop(true);
  }
}
