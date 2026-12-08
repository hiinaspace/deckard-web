// Local signaling stays on this origin. Game packets use an ordered WebRTC data channel.
export interface Link {
  send(packet: unknown): void;
  close(): void;
}

export type Connect = (link: Link) => { receive(packet: unknown): void; closed(): void };

type Signal = { from: string; to?: string; description?: RTCSessionDescriptionInit };

export function localLinks(room: string, host: boolean, connected: Connect) {
  const signal = new BroadcastChannel(`deckard-signal:${room}`);
  let id = crypto.randomUUID();
  const peers = new Map<string, RTCPeerConnection>();
  const opening = new WeakMap<RTCPeerConnection, ReturnType<typeof setTimeout>>();
  let stopped = false;

  function attach(remote: string, pc: RTCPeerConnection, channel: RTCDataChannel) {
    let callbacks: ReturnType<typeof connected> | undefined;
    function activate() {
      clearTimeout(opening.get(pc));
      callbacks ??= connected({
        send(packet) {
          if (channel.readyState === 'open') channel.send(JSON.stringify(packet));
        },
        close: () => drop(remote, pc),
      });
      return callbacks;
    }
    channel.onopen = activate;
    channel.onmessage = event => {
      try { activate().receive(JSON.parse(event.data)); } catch (error) { console.warn(error); }
    };
    channel.onclose = () => {
      drop(remote, pc);
      callbacks?.closed();
    };
  }

  function drop(remote: string, pc: RTCPeerConnection) {
    if (peers.get(remote) !== pc) return;
    peers.delete(remote);
    clearTimeout(opening.get(pc));
    if (!host && !stopped) id = crypto.randomUUID();
    pc.close();
  }

  function peer(remote: string) {
    const pc = new RTCPeerConnection();
    peers.set(remote, pc);
    // If signaling or ICE stalls, release this attempt so discovery can restart.
    opening.set(pc, setTimeout(() => drop(remote, pc), 8000));
    pc.onconnectionstatechange = () => {
      if (['failed', 'disconnected', 'closed'].includes(pc.connectionState)) drop(remote, pc);
    };
    return pc;
  }

  async function describe(pc: RTCPeerConnection, remote: string, description: RTCSessionDescriptionInit) {
    await pc.setLocalDescription(description);
    if (pc.iceGatheringState !== 'complete') {
      await new Promise<void>(resolve => {
        const timer = setTimeout(done, 3500);
        function done() {
          clearTimeout(timer);
          pc.removeEventListener('icegatheringstatechange', changed);
          resolve();
        }
        function changed() { if (pc.iceGatheringState === 'complete') done(); }
        pc.addEventListener('icegatheringstatechange', changed);
        changed();
      });
    }
    if (!stopped && peers.get(remote) === pc) {
      signal.postMessage({ from: id, to: remote, description: pc.localDescription?.toJSON() });
    }
  }

  signal.onmessage = async ({ data }: MessageEvent<Signal>) => {
    if (data.to && data.to !== id) return;
    const remote = data.from;
    let pc = peers.get(remote);
    try {
      if (host && !data.description && !pc) {
        pc = peer(remote);
        attach(remote, pc, pc.createDataChannel('table'));
        await describe(pc, remote, await pc.createOffer());
      } else if (!host && data.description?.type === 'offer' && peers.size === 0) {
        pc = peer(remote);
        pc.ondatachannel = event => attach(remote, pc!, event.channel);
        await pc.setRemoteDescription(data.description);
        await describe(pc, remote, await pc.createAnswer());
      } else if (host && pc && data.description?.type === 'answer' && pc.signalingState === 'have-local-offer') {
        await pc.setRemoteDescription(data.description);
      }
    } catch {
      if (pc) drop(remote, pc);
    }
  };

  function announce() { if (!host && peers.size === 0) signal.postMessage({ from: id }); }
  const discovery = setInterval(announce, 450);
  announce();
  return () => {
    stopped = true;
    clearInterval(discovery);
    signal.close();
    for (const [remote, pc] of peers) drop(remote, pc);
  };
}
