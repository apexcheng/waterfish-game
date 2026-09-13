import assert from 'node:assert/strict';
import test from 'node:test';

import { GROUPINGS } from './rules.js';
import { createRound, dispatchRound, type RoundState } from './state-machine.js';
import type { Card } from './types.js';

const c = (rank: Card['rank'], suit: Card['suit']): Card => ({ rank, suit });

const deck: Card[] = [
  // 庄：QQ + 7/2（9点）
  c('Q', 'spades'), c('Q', 'hearts'), c('7', 'diamonds'), c('2', 'clubs'),
  // 闲1：KK + 6/2（8点），一胜一负，扁担庄家
  c('K', 'spades'), c('K', 'hearts'), c('6', 'diamonds'), c('2', 'spades'),
  // 闲2：AA + 9/A（10点），两扑均胜
  c('A', 'spades'), c('A', 'hearts'), c('9', 'diamonds'), c('A', 'clubs'),
];

function dealAndPair(): RoundState {
  let state = createRound({ dealerId: 'dealer', playerIds: ['p1', 'p2'], deck });
  state = dispatchRound(state, { type: 'DEAL', actorId: 'dealer', targetId: 'dealer', count: 4 });
  state = dispatchRound(state, { type: 'DEAL', actorId: 'dealer', targetId: 'p1', count: 2 });
  state = dispatchRound(state, { type: 'DEAL', actorId: 'dealer', targetId: 'p1', count: 2 });
  state = dispatchRound(state, { type: 'DEAL', actorId: 'dealer', targetId: 'p2', count: 4 });
  assert.equal(state.phase, 'PAIRING');

  state = dispatchRound(state, { type: 'LOCK_HAND', actorId: 'dealer', grouping: GROUPINGS[0] });
  state = dispatchRound(state, { type: 'LOCK_HAND', actorId: 'p1', grouping: GROUPINGS[0] });
  state = dispatchRound(state, { type: 'LOCK_HAND', actorId: 'p2', grouping: GROUPINGS[0] });
  return state;
}

test('只有庄家能发牌，且每人最多四张', () => {
  const initial = createRound({ dealerId: 'dealer', playerIds: ['p1'], deck });
  assert.throws(
    () => dispatchRound(initial, { type: 'DEAL', actorId: 'p1', targetId: 'p1', count: 1 }),
    /只能由庄家/
  );

  let state = dispatchRound(initial, {
    type: 'DEAL', actorId: 'dealer', targetId: 'p1', count: 4,
  });
  assert.throws(
    () => dispatchRound(state, { type: 'DEAL', actorId: 'dealer', targetId: 'p1', count: 1 }),
    /不能超过四张/
  );
});

test('所有人拿满四张后才能进入组牌，组牌锁定后不能修改', () => {
  let state = dealAndPair();
  assert.equal(state.phase, 'DECLARING');
  assert.throws(
    () => dispatchRound(state, { type: 'LOCK_HAND', actorId: 'p1', grouping: GROUPINGS[1] }),
    /当前阶段/
  );
});

test('完整牌局：开牌优先处理，并按闲家逐家立即比牌结算', () => {
  let state = dealAndPair();

  // 故意先声明强攻，再声明开牌；处理时仍应开牌优先。
  state = dispatchRound(state, {
    type: 'DECLARE', actorId: 'p2', declaration: 'attack', revealCardIndex: 0,
  });
  state = dispatchRound(state, { type: 'DECLARE', actorId: 'p1', declaration: 'open' });
  assert.equal(state.phase, 'DEALER_ACTION');
  assert.equal(state.currentTargetId, 'p1');

  state = dispatchRound(state, { type: 'DEALER_DECIDE', actorId: 'dealer', decision: 'pass' });
  assert.equal(state.phase, 'PLAYER_RESPONSE');
  state = dispatchRound(state, { type: 'PLAYER_RESPOND', actorId: 'p1', response: 'counter' });
  assert.equal(state.phase, 'DEALER_ACTION');
  state = dispatchRound(state, { type: 'DEALER_DECIDE', actorId: 'dealer', decision: 'compare' });

  // p1 比完立即记账；随后明确进入 p2 强攻的逐家比牌节点。
  assert.equal(state.phase, 'DEALER_ACTION');
  assert.equal(state.currentTargetId, 'p2');
  assert.equal(state.results.length, 1);
  assert.deepEqual(
    state.results.map(({ playerId, loserId, multiplier }) => ({ playerId, loserId, multiplier })),
    [{ playerId: 'p1', loserId: 'p1', multiplier: 4 }]
  );

  state = dispatchRound(state, { type: 'DEALER_DECIDE', actorId: 'dealer', decision: 'compare' });
  assert.equal(state.phase, 'SETTLEMENT');
  assert.deepEqual(
    state.results.map(({ playerId, loserId, multiplier }) => ({ playerId, loserId, multiplier })),
    [
      { playerId: 'p1', loserId: 'p1', multiplier: 4 },
      { playerId: 'p2', loserId: 'dealer', multiplier: 3 },
    ]
  );

  state = dispatchRound(state, { type: 'COMPLETE_ROUND', actorId: 'dealer' });
  assert.equal(state.phase, 'ROUND_END');
});

test('密牌时庄家只能认输或杀，认输按密牌倍数直接结算', () => {
  let state = createRound({
    dealerId: 'dealer',
    playerIds: ['p1'],
    deck: deck.slice(0, 8),
    closedMultiplier: 2,
  });
  state = dispatchRound(state, { type: 'DEAL', actorId: 'dealer', targetId: 'dealer', count: 4 });
  state = dispatchRound(state, { type: 'DEAL', actorId: 'dealer', targetId: 'p1', count: 4 });
  state = dispatchRound(state, { type: 'LOCK_HAND', actorId: 'dealer', grouping: GROUPINGS[0] });
  state = dispatchRound(state, { type: 'LOCK_HAND', actorId: 'p1', grouping: GROUPINGS[0] });
  state = dispatchRound(state, { type: 'DECLARE', actorId: 'p1', declaration: 'closed' });

  assert.throws(
    () => dispatchRound(state, { type: 'DEALER_DECIDE', actorId: 'dealer', decision: 'pass' }),
    /只能认输或杀/
  );
  state = dispatchRound(state, { type: 'DEALER_DECIDE', actorId: 'dealer', decision: 'concede' });
  assert.equal(state.phase, 'SETTLEMENT');
  assert.equal(state.results[0].loserId, 'dealer');
  assert.equal(state.results[0].multiplier, 2);
});

test('开牌被杀后单扑反攻必须记录所选扑中的公开标记牌', () => {
  let state = createRound({ dealerId: 'dealer', playerIds: ['p1'], deck: deck.slice(0, 8) });
  state = dispatchRound(state, { type: 'DEAL', actorId: 'dealer', targetId: 'dealer', count: 4 });
  state = dispatchRound(state, { type: 'DEAL', actorId: 'dealer', targetId: 'p1', count: 4 });
  state = dispatchRound(state, { type: 'LOCK_HAND', actorId: 'dealer', grouping: GROUPINGS[0] });
  state = dispatchRound(state, { type: 'LOCK_HAND', actorId: 'p1', grouping: GROUPINGS[0] });
  state = dispatchRound(state, { type: 'DECLARE', actorId: 'p1', declaration: 'open' });
  state = dispatchRound(state, { type: 'DEALER_DECIDE', actorId: 'dealer', decision: 'kill' });

  assert.throws(
    () => dispatchRound(state, {
      type: 'PLAYER_RESPOND', actorId: 'p1', response: 'counter', pair: 'big', revealCardIndex: 2,
    }),
    /标记牌必须来自所选/
  );

  state = dispatchRound(state, {
    type: 'PLAYER_RESPOND', actorId: 'p1', response: 'counter', pair: 'big', revealCardIndex: 0,
  });
  assert.equal(state.players.p1.counterPair, 'big');
  assert.equal(state.players.p1.counterRevealCardIndex, 0);
  assert.equal(state.phase, 'SETTLEMENT');
  assert.equal(state.results.length, 1);
});

test('庄家水鱼时跳过声明阶段，所有闲家直接进入四倍结算', () => {
  const waterFishDeck: Card[] = [
    c('K', 'spades'), c('K', 'hearts'), c('7', 'diamonds'), c('7', 'clubs'),
    c('Q', 'spades'), c('Q', 'hearts'), c('6', 'diamonds'), c('2', 'clubs'),
  ];
  let state = createRound({ dealerId: 'dealer', playerIds: ['p1'], deck: waterFishDeck });
  state = dispatchRound(state, { type: 'DEAL', actorId: 'dealer', targetId: 'dealer', count: 4 });
  state = dispatchRound(state, { type: 'DEAL', actorId: 'dealer', targetId: 'p1', count: 4 });
  state = dispatchRound(state, { type: 'LOCK_HAND', actorId: 'dealer', grouping: GROUPINGS[0] });
  state = dispatchRound(state, { type: 'LOCK_HAND', actorId: 'p1', grouping: GROUPINGS[0] });

  assert.equal(state.phase, 'SETTLEMENT');
  assert.deepEqual(state.results[0], {
    playerId: 'p1',
    loserId: 'p1',
    loser: 'player',
    multiplier: 4,
    reason: '庄家水鱼',
  });
});
