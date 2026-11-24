import assert from 'node:assert/strict';
import { mkdtempSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import type { Card } from '../shared/game/types.js';
import { RoomManager } from './room.js';

const deck: Card[] = [
  { rank: '2', suit: 'spades' }, { rank: '2', suit: 'hearts' },
  { rank: '3', suit: 'clubs' }, { rank: '4', suit: 'diamonds' },
  { rank: '5', suit: 'spades' }, { rank: '5', suit: 'hearts' },
  { rank: '6', suit: 'clubs' }, { rank: '7', suit: 'diamonds' },
];

function unwrap<T extends { ok: boolean }>(result: T): Extract<T, { ok: true }> {
  assert.equal(result.ok, true);
  return result as Extract<T, { ok: true }>;
}

test('多人房间由服务端开局，并按玩家裁剪隐藏信息', () => {
  const rooms = new RoomManager(() => [...deck]);
  const dealer = unwrap(rooms.createRoom('测试局', '阿庄'));
  const player = unwrap(rooms.joinRoom(dealer.session.roomId, '小鱼'));

  assert.throws(() => rooms.start(player.session), /只有庄家/);
  rooms.start(dealer.session);

  const dealerView = rooms.view(dealer.session.roomId, 'dealer');
  const playerView = rooms.view(dealer.session.roomId, 'p1');
  assert.equal(dealerView.round?.phase, 'PAIRING');
  assert.deepEqual(dealerView.round?.deck, []);
  assert.deepEqual(playerView.round?.deck, []);
  assert.notDeepEqual(dealerView.round?.players.dealer.cards, playerView.round?.players.dealer.cards);
  assert.equal(playerView.round?.players.dealer.hand, undefined);
  assert.deepEqual(playerView.round?.players.p1.cards, deck.slice(4, 8));
});

test('动作身份由房间会话决定，不能使用客户端 actorId 冒充', () => {
  const rooms = new RoomManager(() => [...deck]);
  const dealer = unwrap(rooms.createRoom('测试局', '阿庄'));
  const player = unwrap(rooms.joinRoom(dealer.session.roomId, '小鱼'));
  rooms.start(dealer.session);

  const grouping = [[0, 1], [2, 3]] as const;
  rooms.dispatch(player.session, { type: 'LOCK_HAND', actorId: 'dealer', grouping });
  assert.equal(rooms.view(dealer.session.roomId, 'dealer').round?.lockedPlayerIds.includes('p1'), true);
  assert.equal(rooms.view(dealer.session.roomId, 'dealer').round?.players.p1.hand, undefined);

  rooms.dispatch(dealer.session, { type: 'LOCK_HAND', actorId: 'p1', grouping });
  assert.throws(
    () => rooms.dispatch(dealer.session, { type: 'DECLARE', actorId: 'p1', declaration: 'open' }),
    /庄家不选择/
  );
  rooms.dispatch(player.session, { type: 'DECLARE', actorId: 'dealer', declaration: 'open' });

  const openView = rooms.view(dealer.session.roomId, 'dealer');
  assert.ok(openView.round?.players.p1.hand, '开牌后庄家应能看到闲家手牌');
  rooms.dispatch(dealer.session, { type: 'DEALER_DECIDE', actorId: 'p1', decision: 'pass' });
  rooms.dispatch(player.session, { type: 'PLAYER_RESPOND', actorId: 'dealer', response: 'accept' });
  rooms.dispatch(dealer.session, { type: 'COMPLETE_ROUND', actorId: 'p1' });
  assert.equal(rooms.view(dealer.session.roomId, 'dealer').round?.phase, 'ROUND_END');
});

test('保存失败不会提前发牌或记账，恢复存储后同一操作可以重试', (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'waterfish-write-'));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'rooms');
  const moved = join(directory, 'unavailable');
  const rooms = new RoomManager(() => deck, path);
  const dealer = unwrap(rooms.createRoom('桌', '庄'));
  unwrap(rooms.joinRoom(dealer.session.roomId, '闲'));
  rooms.start(dealer.session, true);
  const before = rooms.view(dealer.session.roomId, 'dealer');
  const deal = { type: 'DEAL', actorId: 'dealer', targetId: 'p1', count: 1 } as const;
  renameSync(path, moved);
  assert.throws(() => rooms.dispatch(dealer.session, deal), /保存失败/);
  assert.deepEqual(rooms.view(dealer.session.roomId, 'dealer'), before);
  renameSync(moved, path);
  rooms.dispatch(dealer.session, deal);
  const restored = new RoomManager(() => deck, path);
  const view = unwrap(restored.resume(dealer.session)).room;
  assert.equal(view.round?.players.p1.cards.length, 1);
  assert.equal(view.history[0].events.filter((event) => event.count === 1).length, 1);
});
