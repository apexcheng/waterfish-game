import assert from 'node:assert/strict';
import test from 'node:test';
import type { AddressInfo } from 'node:net';

import { io as createClient, type Socket } from 'socket.io-client';

import type { ClientToServerEvents, RoomReply, ServerToClientEvents } from '../shared/room/protocol.js';
import { createGameServer } from './index.js';

type TestSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

function connect(url: string): Promise<TestSocket> {
  return new Promise((resolve, reject) => {
    const socket: TestSocket = createClient(url, { transports: ['websocket'], forceNew: true });
    socket.once('connect', () => resolve(socket));
    socket.once('connect_error', reject);
  });
}

function createRoom(socket: TestSocket, roomName: string, playerName: string): Promise<RoomReply> {
  return new Promise((resolve) => socket.emit('room:create', { roomName, playerName }, resolve));
}

function joinRoom(socket: TestSocket, roomId: string, playerName: string): Promise<RoomReply> {
  return new Promise((resolve) => socket.emit('room:join', { roomId, playerName }, resolve));
}

test('两个 Socket.IO 客户端可以创建、加入并收到同一房间开局状态', async (context) => {
  const { httpServer, io } = createGameServer();
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  context.after(async () => {
    await io.close();
    httpServer.close();
  });
  const port = (httpServer.address() as AddressInfo).port;
  const url = `http://127.0.0.1:${port}`;
  const dealer = await connect(url);
  const player = await connect(url);
  context.after(() => { dealer.disconnect(); player.disconnect(); });

  const created = await createRoom(dealer, '联机测试', '庄家');
  assert.equal(created.ok, true);
  if (!created.ok) return;
  const joined = await joinRoom(player, created.session.roomId, '闲家');
  assert.equal(joined.ok, true);

  const playerStarted = new Promise<void>((resolve) => {
    player.on('room:update', (room) => {
      if (room.round?.phase === 'PAIRING') resolve();
    });
  });
  const startReply = await new Promise<{ ok: boolean; error?: string }>((resolve) => dealer.emit('room:start', resolve));
  assert.equal(startReply.ok, true);
  await playerStarted;
});
