import { expect, test, type BrowserContext, type WebSocketRoute } from '@playwright/test';

// The online path (Trystero signaling, then a WebRTC data channel) between two isolated browser
// profiles. Signaling goes through a fake Nostr relay served here (from libregloom's online test);
// DECKARD_PUBLIC_RELAYS=1 uses the real public relays instead.

interface Event {
  id: string;
  kind: number;
  created_at: number;
  tags: string[][];
}
interface Filter {
  kinds?: number[];
  since?: number;
  '#x'?: string[];
}
function testRelay() {
  const history = new Map<string, Event>();
  const sockets = new Map<WebSocketRoute, Map<string, Filter>>();
  function deliver(socket: WebSocketRoute, id: string, filter: Filter, event: Event) {
    if (filter.kinds && !filter.kinds.includes(event.kind)) return;
    if (filter.since && event.created_at < filter.since) return;
    if (filter['#x'] && !event.tags.some(([key, val]) => key === 'x' && filter['#x']!.includes(val))) return;
    socket.send(JSON.stringify(['EVENT', id, event]));
  }
  return async (context: BrowserContext) => {
    await context.routeWebSocket('ws://127.0.0.1:4199/', socket => {
      const subscriptions = new Map<string, Filter>();
      sockets.set(socket, subscriptions);
      socket.onClose(() => { sockets.delete(socket); });
      socket.onMessage(msg => {
        const [action, arg, filter] = JSON.parse(String(msg));
        if (action === 'REQ') {
          subscriptions.set(arg, filter);
          for (const event of history.values()) deliver(socket, arg, filter, event);
          socket.send(JSON.stringify(['EOSE', arg]));
        } else if (action === 'CLOSE') {
          subscriptions.delete(arg);
        } else if (action === 'EVENT') {
          const event: Event = arg;
          socket.send(JSON.stringify(['OK', event.id, true, '']));
          if (history.has(event.id)) return;
          history.set(event.id, event);
          for (const [client, filters] of sockets) {
            for (const [id, wanted] of filters) deliver(client, id, wanted, event);
          }
        }
      });
    });
  };
}

test('host online, join from another browser profile by the invite code, play over the link', async ({ browser }) => {
  test.setTimeout(60_000);
  const relay = testRelay();
  const [hostCtx, guestCtx] = await Promise.all([browser.newContext(), browser.newContext()]);
  try {
    if (!(globalThis as any).process?.env.DECKARD_PUBLIC_RELAYS) await Promise.all([hostCtx, guestCtx].map(relay));
    const open = async (ctx: BrowserContext) => {
      const page = await ctx.newPage();
      await page.goto('/?test&offline');
      await page.waitForFunction(() => '__deckard' in window);
      return (fn: string, ...a: unknown[]) => page.evaluate(([fn, a]) => (window as any).__deckard[fn as string](...(a as unknown[])), [fn, a] as const);
    };
    const host = await open(hostCtx);
    await host('loadFixture');
    const invite = await host('hostOnline') as string;
    const code = /#join=(.+)$/.exec(invite)![1];
    const guest = await open(guestCtx);
    await guest('joinOnline', code);
    await expect.poll(async () => (await guest('net') as { seat: number }).seat, { timeout: 30_000 }).toBe(1);
    const pile = ((await host('frames', 1)) as { decklets: { id: string; n: number }[] }).decklets.find(x => x.n === 8)!.id;
    expect(((await guest('dispatch', { t: 'tap', d: pile })) as { ok: boolean }).ok).toBe(true);
    await expect.poll(async () => ((await host('frames', 1)) as { decklets: { id: string; tapped: boolean }[] }).decklets.find(x => x.id === pile)!.tapped, { timeout: 10_000 }).toBe(true);
  } finally {
    await Promise.all([hostCtx.close(), guestCtx.close()]);
  }
});
