import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import test from 'node:test';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { io as createClient, type Socket } from 'socket.io-client';

import { cupTotal } from '../shared/game/table-history.js';
import type { Card } from '../shared/game/types.js';
import type { ClientToServerEvents, ReactionKind, RoomReaction, RoomReply, ServerToClientEvents } from '../shared/room/protocol.js';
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

  const received: RoomReaction[] = [];
  dealer.on('room:reaction', (reaction) => received.push(reaction));
  const second = await createRoom(dealer, '另一桌', '换桌');
  assert.ok(second.ok);
  assert.deepEqual(await player.emitWithAck('room:reaction', 'nudge'), { ok: true });
  assert.equal((await dealer.emitWithAck('room:reaction', 'invalid' as ReactionKind)).ok, false);
  assert.deepEqual(await dealer.emitWithAck('room:reaction', 'knock'), { ok: true });
  assert.deepEqual(received, [{ roomId: second.session.roomId, playerId: 'dealer', kind: 'knock' }]);
});

test('服务重启后恢复玩家身份、进行中的牌局和逐笔杯账', { timeout: 10000 }, async (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'waterfish-server-'));
  const deck: Card[] = [
    { rank: '2', suit: 'hearts' }, { rank: '2', suit: 'spades' },
    { rank: '3', suit: 'clubs' }, { rank: '4', suit: 'diamonds' },
    { rank: '5', suit: 'hearts' }, { rank: '5', suit: 'spades' },
    { rank: '6', suit: 'clubs' }, { rank: '7', suit: 'diamonds' },
  ];
  async function launch() {
    const { httpServer, io } = createGameServer({ dataDirectory: directory, deckFactory: () => deck });
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
    return { io, url: `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}` };
  }
  let server = await launch();
  let dealer = await connect(server.url);
  let player = await connect(server.url);
  context.after(async () => {
    dealer.disconnect();
    player.disconnect();
    await server.io.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const created = await createRoom(dealer, '周末', '阿庄');
  assert.ok(created.ok);
  const joined = await joinRoom(player, created.session.roomId, '阿鱼');
  assert.ok(joined.ok);
  const grouping = [[0, 1], [2, 3]] as const;
  const lock = { type: 'LOCK_HAND', actorId: 'ignored', grouping } as const;
  const declare = { type: 'DECLARE', actorId: 'ignored', declaration: 'closed' } as const;
  const concede = { type: 'DEALER_DECIDE', actorId: 'ignored', decision: 'concede' } as const;
  const complete = { type: 'COMPLETE_ROUND', actorId: 'ignored' } as const;

  assert.ok((await dealer.emitWithAck('room:start-manual')).ok);
  const deal = { type: 'DEAL', actorId: 'ignored', targetId: 'dealer', count: 4 } as const;
  assert.equal((await player.emitWithAck('room:action', deal)).ok, false);
  assert.ok((await dealer.emitWithAck('room:action', deal)).ok);
  assert.ok((await dealer.emitWithAck('room:action', { ...deal, targetId: 'p1' })).ok);
  assert.ok((await dealer.emitWithAck('room:action', lock)).ok);
  assert.ok((await player.emitWithAck('room:action', lock)).ok);
  assert.ok((await player.emitWithAck('room:action', declare)).ok);
  assert.ok((await dealer.emitWithAck('room:action', concede)).ok);
  assert.ok((await dealer.emitWithAck('room:action', complete)).ok);
  assert.ok((await dealer.emitWithAck('room:start')).ok);
  assert.ok((await dealer.emitWithAck('room:action', lock)).ok);

  dealer.disconnect();
  player.disconnect();
  await server.io.close();
  server = await launch();
  dealer = await connect(server.url);
  player = await connect(server.url);
  assert.equal((await player.emitWithAck('room:resume', { ...joined.session, token: 'invalid' })).ok, false);
  const resumed = await player.emitWithAck('room:resume', joined.session);
  assert.ok(resumed.ok);
  assert.equal(resumed.room.players.find((seat) => seat.isDealer)?.connected, false);
  assert.equal(resumed.room.round?.phase, 'PAIRING');
  assert.equal(resumed.room.round?.players.dealer.hand, undefined);
  assert.deepEqual(resumed.room.round?.players.p1.cards, deck.slice(4));
  assert.deepEqual(resumed.room.round?.deck, []);
  assert.deepEqual(resumed.room.history.map((item) => [item.number, item.complete]), [[1, true], [2, false]]);
  const first = resumed.room.history[0];
  assert.deepEqual(first.events.filter((event) => event.count), [
    { actorId: 'dealer', targetId: 'dealer', count: 4, label: '发了 4 张牌' },
    { actorId: 'dealer', targetId: 'p1', count: 4, label: '发了 4 张牌' },
  ]);
  assert.deepEqual(first.events.filter((event) => event.label === '摆好了'), [
    { actorId: 'dealer', label: '摆好了' }, { actorId: 'p1', label: '摆好了' },
  ]);
  assert.doesNotMatch(JSON.stringify(resumed.room.history), /grouping|revealCardIndex|cards|token/);
  assert.equal(cupTotal(resumed.room.history, 'dealer'), 2);
  const dealerResume = await dealer.emitWithAck('room:resume', created.session);
  assert.ok(dealerResume.ok);
  assert.deepEqual(dealerResume.room.history, resumed.room.history);
  assert.ok(dealerResume.room.round?.players.dealer.hand);
  assert.ok((await player.emitWithAck('room:action', lock)).ok);
  assert.ok((await player.emitWithAck('room:action', declare)).ok);
  assert.ok((await dealer.emitWithAck('room:action', concede)).ok);
  const updated = await dealer.emitWithAck('room:resume', created.session);
  assert.ok(updated.ok);
  assert.equal(cupTotal(updated.room.history, 'dealer'), 4);
  assert.equal(updated.room.history[1].results.length, 1);
});
