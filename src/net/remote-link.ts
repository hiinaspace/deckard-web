import type { Connect, Link } from './link';

export interface RemoteOptions {
  room: string;
  password: string;
  hostId?: string;
  onHostIdentity?: (identity: string) => void;
  onError: (message: string) => void;
}

export function remoteLinks(options: RemoteOptions, connected: Connect) {
  let stopped = false;
  let release = () => {};
  void import('trystero').then(({ joinRoom }) => {
    if (stopped) return;
    const relay = import.meta.env.VITE_TRYSTERO_RELAY;
    const room = joinRoom({
      appId: 'deckard-web-v1',
      password: options.password,
      identity: options.hostId ? 'none' : 'local',
      ...(relay ? { relayConfig: { urls: [relay], redundancy: 1 } } : {}),
    }, options.room);
    const wire = room.makeAction<string>('deckard-v1');
    const peers = new Map<string, ReturnType<Connect>>();
    const blocked = new Set<string>();
    const allowed = (userId: string) => !options.hostId || options.hostId === userId;

    function forget(peerId: string) {
      const callbacks = peers.get(peerId);
      peers.delete(peerId);
      callbacks?.closed();
    }

    function peer(peerId: string, userId: string) {
      if (stopped || !allowed(userId) || blocked.has(peerId)) return;
      if (!peers.has(peerId)) {
        const link: Link = {
          send(packet) {
            void wire.send(JSON.stringify(packet), { target: peerId }).catch(() => forget(peerId));
          },
          close() {
            blocked.add(peerId);
            forget(peerId);
          },
        };
        peers.set(peerId, connected(link));
      }
      return peers.get(peerId);
    }

    wire.onMessage((message, { peerId, userId }) => {
      if (typeof message !== 'string' || message.length > 524_288) return;
      try { peer(peerId, userId)?.receive(JSON.parse(message)); } catch { /* Ignore malformed packets. */ }
    });
    room.onPeerJoin(({ peerId, userId }) => { peer(peerId, userId); });
    room.onPeerLeave(({ peerId }) => { blocked.delete(peerId); forget(peerId); });
    room.onError(error => {
      if (!stopped && error.code === 'relay-failed') options.onError('Waiting for the signaling relay…');
    });
    release = () => {
      for (const id of peers.keys()) forget(id);
      void room.leave().catch(() => {});
    };
    void room.getSelf().then(self => {
      if (!stopped) options.onHostIdentity?.(self.userId);
    }).catch(() => { if (!stopped) options.onError('Could not initialize the online table.'); });
  }).catch(() => { if (!stopped) options.onError('Could not start online signaling.'); });
  return () => {
    stopped = true;
    release();
  };
}
