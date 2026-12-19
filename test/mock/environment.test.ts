import { describe, expect, test } from '@jest/globals';

import { WebSocket } from 'ws';

import { MockEnvironment } from './environment.ts';
import type { RTCPeerConnectionInterface, WebSocketInterface } from '../../src/common/interfaces.ts';

const BACKLOG = 511;

describe('mock environment', () => {
  describe('client', () => {
    test('Can connect over WebRTC to another client', async () => {
      const world = new MockEnvironment();
      const clientA = world.createClient();
      const clientB = world.createClient();

      // Create peer connections.
      const pcA = new clientA.RTCPeerConnection();
      const pcB = new clientB.RTCPeerConnection();

      function getIceCandidates(pc: RTCPeerConnectionInterface): Promise<RTCIceCandidateInit[]> {
        return new Promise((resolve) => {
          const candidates: RTCIceCandidateInit[] = [];
          function oncandidate(event: RTCPeerConnectionIceEvent) {
            if (event.candidate) {
              candidates.push(event.candidate);
            } else {
              pc.removeEventListener('icecandidate', oncandidate);
              resolve(candidates);
            }
          }
          pc.addEventListener('icecandidate', oncandidate);
        });
      }
      const aCandidates = getIceCandidates(pcA);
      const bCandidates = getIceCandidates(pcB);

      const connected = new Promise<void>((resolve) => {
        function checkState() {
          if (pcA.connectionState === 'connected' && pcB.connectionState === 'connected') {
            pcA.removeEventListener('connectionstatechange', checkState);
            pcB.removeEventListener('connectionstatechange', checkState);
            resolve();
          }
        }
        pcA.addEventListener('connectionstatechange', checkState);
        pcB.addEventListener('connectionstatechange', checkState);
        checkState();
      });

      // Create offer data channel, receive on other end.
      const dcA = pcA.createDataChannel('test');
      function getDataChannelPromise(pc: RTCPeerConnectionInterface): Promise<RTCDataChannel> {
        return new Promise((resolve) => {
          pc.addEventListener('datachannel', (event) => {
            resolve(event.channel);
          }, { once: true });
        });
      }
      const dcBPromise = getDataChannelPromise(pcB);

      // Handle offer/answer exchange.
      const offer = await pcA.createOffer();
      await pcA.setLocalDescription(offer);
      await pcB.setRemoteDescription(offer);
      const answer = await pcB.createAnswer();
      await pcB.setLocalDescription(answer);
      await pcA.setRemoteDescription(answer);
      for (const candidate of await aCandidates) {
        await pcB.addIceCandidate(candidate);
      }
      for (const candidate of await bCandidates) {
        await pcA.addIceCandidate(candidate);
      }

      // Await connection.
      await connected;
      const dcB = await dcBPromise;

      // Test data channel communication.
      const messageFromAToB = new Promise<string>((resolve) => {
        dcB.addEventListener('message', (event) => {
          resolve(event.data as string);
        }, { once: true });
      });
      const messageFromBToA = new Promise<string>((resolve) => {
        dcA.addEventListener('message', (event) => {
          resolve(event.data as string);
        }, { once: true });
      });
      dcA.send('hello from A');
      dcB.send('hello from B');
      expect(await messageFromAToB).toBe('hello from A');
      expect(await messageFromBToA).toBe('hello from B');

      // Clean up.
      pcA.close();
      pcB.close();
    });

    test('Delivers media tracks via addTrack and track events', async () => {
      const world = new MockEnvironment();
      const clientA = world.createClient({ latency: 10 });
      const clientB = world.createClient({ latency: 10 });

      const pcA = new clientA.RTCPeerConnection();
      const pcB = new clientB.RTCPeerConnection();

      const trackA = {
        id: 'audio-track-a',
        kind: 'audio',
        enabled: true,
        stop: () => {},
      };
      const streamA = {
        id: 'stream-a',
        getTracks: () => [trackA],
        getAudioTracks: () => [trackA],
      };

      const sender = pcA.addTrack!(trackA, streamA);
      expect(pcA.getSenders!().length).toBe(1);
      expect(sender.track).toBe(trackA);

      const trackReceivedOnB = new Promise<{
        trackId: string;
        streamId: string;
      }>((resolve) => {
        pcB.addEventListener(
          'track',
          (ev) => {
            resolve({
              trackId: ev.track.id,
              streamId: ev.streams[0].id,
            });
          },
          { once: true }
        );
      });

      const gatherIce = (pc: RTCPeerConnectionInterface) =>
        new Promise<RTCIceCandidateInit[]>((resolve) => {
          const list: RTCIceCandidateInit[] = [];
          const handler = (ev: RTCPeerConnectionIceEvent) => {
            if (ev.candidate) list.push(ev.candidate);
            else {
              pc.removeEventListener('icecandidate', handler);
              resolve(list);
            }
          };
          pc.addEventListener('icecandidate', handler);
        });

      const aIce = gatherIce(pcA);
      const bIce = gatherIce(pcB);

      const offer = await pcA.createOffer();
      await pcA.setLocalDescription(offer);
      await pcB.setRemoteDescription(offer);
      const answer = await pcB.createAnswer();
      await pcB.setLocalDescription(answer);
      await pcA.setRemoteDescription(answer);
      for (const c of await aIce) await pcB.addIceCandidate(c);
      for (const c of await bIce) await pcA.addIceCandidate(c);

      expect(await trackReceivedOnB).toEqual({
        trackId: 'audio-track-a',
        streamId: 'stream-a',
      });

      pcA.removeTrack!(sender);
      expect(pcA.getSenders!().length).toBe(0);

      pcA.close();
      pcB.close();
    });

    test('Delays WebRTC connection, messaging, and close by simulated latency', async () => {
      const world = new MockEnvironment();
      const clientA = world.createClient({ latency: 40 });
      const clientB = world.createClient({ latency: 60 });
      // Average latency between A and B is 50ms.

      const pcA = new clientA.RTCPeerConnection();
      const pcB = new clientB.RTCPeerConnection();

      const getIceCandidates = (pc: RTCPeerConnectionInterface) =>
        new Promise<RTCIceCandidateInit[]>((resolve) => {
          const candidates: RTCIceCandidateInit[] = [];
          const onCandidate = (event: RTCPeerConnectionIceEvent) => {
            if (event.candidate) {
              candidates.push(event.candidate);
            } else {
              pc.removeEventListener('icecandidate', onCandidate);
              resolve(candidates);
            }
          };
          pc.addEventListener('icecandidate', onCandidate);
        });

      const aCandidates = getIceCandidates(pcA);
      const bCandidates = getIceCandidates(pcB);

      const connected = new Promise<void>((resolve) => {
        const check = () => {
          if (
            pcA.connectionState === 'connected' &&
            pcB.connectionState === 'connected'
          ) {
            pcA.removeEventListener('connectionstatechange', check);
            pcB.removeEventListener('connectionstatechange', check);
            resolve();
          }
        };
        pcA.addEventListener('connectionstatechange', check);
        pcB.addEventListener('connectionstatechange', check);
      });

      const dcA = pcA.createDataChannel('latency-test');
      const dcBPromise = new Promise<RTCDataChannel>((resolve) => {
        pcB.addEventListener('datachannel', (ev) => resolve(ev.channel), {
          once: true,
        });
      });

      const offer = await pcA.createOffer();
      await pcA.setLocalDescription(offer);
      await pcB.setRemoteDescription(offer);
      const answer = await pcB.createAnswer();
      await pcB.setLocalDescription(answer);
      await pcA.setRemoteDescription(answer);
      for (const c of await aCandidates) await pcB.addIceCandidate(c);
      for (const c of await bCandidates) await pcA.addIceCandidate(c);

      await connected;
      expect(world.clock.now()).toBe(50);

      const dcB = await dcBPromise;
      const received = new Promise<string>((resolve) => {
        dcB.addEventListener('message', (ev) => resolve(ev.data as string), {
          once: true,
        });
      });
      dcA.send('ping');
      expect(await received).toBe('ping');
      expect(world.clock.now()).toBe(100);

      const bClosed = new Promise<void>((resolve) => {
        pcB.addEventListener('connectionstatechange', () => {
          if (pcB.connectionState === 'closed') resolve();
        });
      });
      pcA.close();
      expect(pcA.connectionState).toBe('closed');
      await bClosed;
      expect(world.clock.now()).toBe(150);
    });

    test('Dynamically updates simulated latency when client.latency is modified', () => {
      const world = new MockEnvironment();
      const clientA = world.createClient({ latency: 20 });
      const clientB = world.createClient({ latency: 40 });
      expect(clientA.latency).toBe(20);
      expect(clientA.latencyTo(clientB)).toBe(30);
      clientB.latency = 80;
      expect(clientB.latency).toBe(80);
      expect(clientA.latencyTo(clientB)).toBe(50);
    });

    test('Stores and returns RTCConfiguration on MockRTCPeerConnection', () => {
      const world = new MockEnvironment();
      const client = world.createClient();
      const iceServers: RTCIceServer[] = [
        { urls: 'stun:stun.example.org:3478' },
      ];
      const pc = new client.RTCPeerConnection({ iceServers });
      expect(pc.getConfiguration?.()).toEqual({ iceServers });
      expect(pc.iceConnectionState).toBe('new');
      pc.close();
      expect(pc.iceConnectionState).toBe('closed');
    });

    test('dropWebRTC transitions active data or media peer connections to failed', async () => {
      const world = new MockEnvironment();
      const clientA = world.createClient({ latency: 10 });
      const clientB = world.createClient({ latency: 10 });

      const connectPair = async (withDataChannel: boolean) => {
        const pcA = new clientA.RTCPeerConnection();
        const pcB = new clientB.RTCPeerConnection();
        if (withDataChannel) {
          pcA.createDataChannel('ch');
        }
        const gather = (pc: RTCPeerConnectionInterface) =>
          new Promise<RTCIceCandidateInit[]>((resolve) => {
            const list: RTCIceCandidateInit[] = [];
            const fn = (ev: RTCPeerConnectionIceEvent) => {
              if (ev.candidate) list.push(ev.candidate);
              else {
                pc.removeEventListener('icecandidate', fn);
                resolve(list);
              }
            };
            pc.addEventListener('icecandidate', fn);
          });
        const aIce = gather(pcA);
        const bIce = gather(pcB);
        const connected = new Promise<void>((resolve) => {
          const check = () => {
            if (
              pcA.connectionState === 'connected' &&
              pcB.connectionState === 'connected'
            ) {
              resolve();
            }
          };
          pcA.addEventListener('connectionstatechange', check);
          pcB.addEventListener('connectionstatechange', check);
        });
        const offer = await pcA.createOffer();
        await pcA.setLocalDescription(offer);
        await pcB.setRemoteDescription(offer);
        const answer = await pcB.createAnswer();
        await pcB.setLocalDescription(answer);
        await pcA.setRemoteDescription(answer);
        for (const c of await aIce) await pcB.addIceCandidate(c);
        for (const c of await bIce) await pcA.addIceCandidate(c);
        await connected;
        return { pcA, pcB };
      };

      const dataPair = await connectPair(true);
      const mediaPair = await connectPair(false);

      // Dropping only 'media' leaves 'data' connected and fails 'media' on both ends.
      const mediaBFailed = new Promise<void>((resolve) => {
        mediaPair.pcB.addEventListener('connectionstatechange', () => {
          if (mediaPair.pcB.connectionState === 'failed') resolve();
        });
      });
      expect(world.dropWebRTC(clientA, clientB, 'failed', 'media')).toBe(1);
      expect(mediaPair.pcA.connectionState).toBe('failed');
      expect(dataPair.pcA.connectionState).toBe('connected');
      await mediaBFailed;
      expect(mediaPair.pcB.connectionState).toBe('failed');
      expect(dataPair.pcB.connectionState).toBe('connected');

      dataPair.pcA.close();
      dataPair.pcB.close();
    });

    test('MockRTCPeerConnection.getStats reports simulated outbound-rtp media bytesSent', async () => {
      const world = new MockEnvironment();
      const clientA = world.createClient({ latency: 10 });
      const clientB = world.createClient({ latency: 10 });
      const pcA = new clientA.RTCPeerConnection();
      const pcB = new clientB.RTCPeerConnection();

      const track = { id: 'audio-1', kind: 'audio', enabled: true, stop() {} };
      pcA.addTrack?.(track, { id: 'stream-1', getTracks: () => [track], getAudioTracks: () => [track] });

      const gather = (pc: RTCPeerConnectionInterface) =>
        new Promise<RTCIceCandidateInit[]>((resolve) => {
          const list: RTCIceCandidateInit[] = [];
          const fn = (ev: RTCPeerConnectionIceEvent) => {
            if (ev.candidate) list.push(ev.candidate);
            else {
              pc.removeEventListener('icecandidate', fn);
              resolve(list);
            }
          };
          pc.addEventListener('icecandidate', fn);
        });
      const aIce = gather(pcA);
      const bIce = gather(pcB);

      const offer = await pcA.createOffer();
      await pcA.setLocalDescription(offer);
      await pcB.setRemoteDescription(offer);
      const answer = await pcB.createAnswer();
      await pcB.setLocalDescription(answer);
      await pcA.setRemoteDescription(answer);
      for (const c of await aIce) await pcB.addIceCandidate(c);
      for (const c of await bIce) await pcA.addIceCandidate(c);

      expect(clientA.addMockMediaBytesSent(12_345, clientB)).toBe(1);
      const report = await pcA.getStats!();
      let outboundBytes = 0;
      for (const [, stat] of report) {
        if (stat.type === 'outbound-rtp' && stat.bytesSent) {
          outboundBytes += stat.bytesSent;
        }
      }
      expect(outboundBytes).toBe(12_345);

      pcA.close();
      pcB.close();
    });

    test('blockWebRTC kind="media" blocks media-only PCs while allowing data PCs, and setLatencyTo overrides pairwise latency', async () => {
      const world = new MockEnvironment();
      const clientA = world.createClient({ latency: 10 });
      const clientB = world.createClient({ latency: 10 });
      clientA.setLatencyTo(clientB, 75);
      clientB.setLatencyTo(clientA, 75);
      expect(clientA.latencyTo(clientB)).toBe(75);

      world.blockWebRTC(clientA, clientB, true, 'media');
      expect(world.isWebRtcBlocked(clientA, clientB, 'media')).toBe(true);
      expect(world.isWebRtcBlocked(clientA, clientB, 'data')).toBe(false);

      const handshake = async (withData: boolean) => {
        const pcA = new clientA.RTCPeerConnection();
        const pcB = new clientB.RTCPeerConnection();
        if (withData) pcA.createDataChannel('ordered');
        const gather = (pc: RTCPeerConnectionInterface) =>
          new Promise<RTCIceCandidateInit[]>((resolve) => {
            const list: RTCIceCandidateInit[] = [];
            const fn = (ev: RTCPeerConnectionIceEvent) => {
              if (ev.candidate) list.push(ev.candidate);
              else {
                pc.removeEventListener('icecandidate', fn);
                resolve(list);
              }
            };
            pc.addEventListener('icecandidate', fn);
          });
        const aIce = gather(pcA);
        const bIce = gather(pcB);
        const settled = new Promise<string>((resolve) => {
          pcA.addEventListener('connectionstatechange', () => {
            if (
              pcA.connectionState === 'connected' ||
              pcA.connectionState === 'failed'
            ) {
              resolve(pcA.connectionState);
            }
          });
        });
        const offer = await pcA.createOffer();
        await pcA.setLocalDescription(offer);
        await pcB.setRemoteDescription(offer);
        const answer = await pcB.createAnswer();
        await pcB.setLocalDescription(answer);
        await pcA.setRemoteDescription(answer);
        for (const c of await aIce) await pcB.addIceCandidate(c);
        for (const c of await bIce) await pcA.addIceCandidate(c);
        const state = await settled;
        pcA.close();
        pcB.close();
        return state;
      };

      expect(await handshake(true)).toBe('connected');
      expect(await handshake(false)).toBe('failed');
    });
  });
  describe('server', () => {
    test('Can simulate a fetch from a server with latency', async () => {
      const world = new MockEnvironment();
      const hostname = 'test.com';
      const clientServer = world.createClient({ address: hostname });
      const server = clientServer.createServer((req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('server response');
      });
      await new Promise(resolve => {
        server.listen(8000, hostname, BACKLOG, resolve);
      });

      const address = `http://${hostname}:8000`;
      const client = world.createClient({ latency: 100 });
      const response = await client.fetch(`${address}/passed-url`, {
        method: 'GET',
      });
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toBe('text/plain');
      const responseText = await response.text();
      expect(responseText).toBe('server response');
      expect(world.clock.now()).toBe(100);
      await new Promise(resolve => server.close(resolve));
    });
    test('Can simulate a websocket connection with a server with latency', async () => {
      const world = new MockEnvironment();
      const hostname = 'test.com';
      const clientServer = world.createClient({ address: hostname });
      const server = clientServer.createServer((req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('');
      });
      const wss = new clientServer.WebSocketServer({ server });
      const swsPromise: Promise<WebSocketInterface> = new Promise(resolve => {
        wss.on('connection', (ws) => {
          resolve(ws);
        });
      });
      await new Promise(resolve => {
        server.listen(8000, hostname, BACKLOG, resolve.bind(null, server));
      });

      // Connect client.
      const address = `ws://${hostname}:8000`;
      const client = world.createClient({ latency: 100 });
      const ws = new client.WebSocket(address);
      expect(ws.readyState).toBe(WebSocket.CONNECTING);

      // Await open promises.
      const promises = await Promise.all([swsPromise, new Promise(resolve => { ws.addEventListener('open', resolve); })]);
      const sws = promises[0];
      expect(ws.readyState).toBe(WebSocket.OPEN);
      expect(world.clock.now()).toBe(100);

      // Send a message to the server.
      const serverMessage = new Promise(resolve => {
        sws.addEventListener('message', (event) => {
          resolve(event.data);
        }, {once: true});
      });
      ws.send('Hello server');
      expect(await serverMessage).toBe('Hello server');

      // Send a message to the client.
      const clientMessage = new Promise(resolve => {
        ws.addEventListener('message', (event) => {
          resolve(event.data);
        }, {once: true});
      });
      sws.send('Hello client');
      expect(await clientMessage).toBe('Hello client');
      expect(world.clock.now()).toBe(200);

      // Close the connection.
      const closePromises = Promise.all([
        new Promise(resolve => ws.addEventListener('close', resolve)),
        new Promise(resolve => sws.addEventListener('close', resolve)),
      ]);
      ws.close();
      await closePromises;
      expect(ws.readyState).toBe(WebSocket.CLOSED);
      expect(world.clock.now()).toBe(300);
      await new Promise(resolve => server.close(resolve));
    });

    test('Delivers messages sent synchronously inside WebSocket connection handler', async () => {
      const world = new MockEnvironment();
      const hostname = 'test.com';
      const clientServer = world.createClient({ address: hostname });
      const server = clientServer.createServer((_req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('');
      });
      const wss = new clientServer.WebSocketServer({ server });
      wss.on('connection', (ws) => {
        ws.send('immediate-greeting');
      });
      await new Promise((resolve) => {
        server.listen(8001, hostname, BACKLOG, resolve.bind(null, server));
      });

      const client = world.createClient({ latency: 50 });
      const ws = new client.WebSocket(`ws://${hostname}:8001`);
      const events: string[] = [];
      const greeting = new Promise<string>((resolve) => {
        ws.addEventListener('open', () => {
          events.push('open');
        });
        ws.addEventListener('message', (event) => {
          events.push(`message:${String(event.data)}`);
          resolve(String(event.data));
        });
      });

      expect(await greeting).toBe('immediate-greeting');
      expect(events).toEqual(['open', 'message:immediate-greeting']);
      expect(world.clock.now()).toBe(50);

      ws.close();
      await new Promise((resolve) => server.close(resolve));
    });

    test('Preserves listeners added while removing the last listener inside a message handler', async () => {
      const world = new MockEnvironment();
      const hostname = 'swap.test';
      const clientServer = world.createClient({ address: hostname });
      const server = clientServer.createServer((_req, res) => {
        res.writeHead(200);
        res.end('');
      });
      const wss = new clientServer.WebSocketServer({ server });
      let serverWs: WebSocketInterface | null = null;
      wss.on('connection', (ws) => {
        serverWs = ws;
        ws.send('first');
      });
      await new Promise((resolve) => {
        server.listen(8002, hostname, BACKLOG, resolve.bind(null, server));
      });

      const client = world.createClient({ latency: 20 });
      const ws = new client.WebSocket(`ws://${hostname}:8002`);
      const received: string[] = [];
      const secondDone = new Promise<void>((resolve) => {
        const secondListener = (ev: MessageEvent) => {
          received.push(`second:${String(ev.data)}`);
          resolve();
        };
        const firstListener = (ev: MessageEvent) => {
          received.push(`first:${String(ev.data)}`);
          ws.removeEventListener('message', firstListener);
          ws.addEventListener('message', secondListener);
          serverWs!.send('second');
        };
        ws.addEventListener('message', firstListener);
      });

      await secondDone;
      expect(received).toEqual(['first:first', 'second:second']);

      ws.close();
      await new Promise((resolve) => server.close(resolve));
    });
  });
});
