import assert from 'node:assert/strict';
import test from 'node:test';

import {
  UnresolvedRuleError,
  arrangeHand,
  calculatePoint,
  comparePair,
  compareWholeHand,
  evaluatePair,
  GROUPINGS,
  resolveSettlement,
} from './rules.js';
import type { Card, Grouping } from './types.js';

const c = (rank: Card['rank'], suit: Card['suit'] = 'spades'): Card => ({ rank, suit });
const grouping: Grouping = [[0, 1], [2, 3]];

test('J/Q/K 计 0，A 计 1，点数按规则换算', () => {
  assert.equal(calculatePoint(c('J'), c('A')), 1);
  assert.equal(calculatePoint(c('Q'), c('K')), 0);
  assert.equal(calculatePoint(c('7'), c('6')), 3);
  assert.equal(calculatePoint(c('6'), c('4')), 10);
  assert.equal(calculatePoint(c('10'), c('K')), 10);
});

test('对子识别为豹，豹大于点数牌', () => {
  const leopard = evaluatePair(c('Q'), c('Q', 'hearts'));
  const point = evaluatePair(c('10'), c('K', 'hearts'));
  assert.equal(leopard.type, 'leopard');
  assert.equal(comparePair(leopard, point), 1);
});

test('豹子牌面 A > K > Q', () => {
  const aa = evaluatePair(c('A'), c('A', 'hearts'));
  const kk = evaluatePair(c('K'), c('K', 'hearts'));
  const qq = evaluatePair(c('Q'), c('Q', 'hearts'));
  assert.equal(comparePair(aa, kk), 1);
  assert.equal(comparePair(kk, qq), 1);
});

test('相同豹子不比花色，返回 tie', () => {
  const dealer = evaluatePair(c('K', 'spades'), c('K', 'hearts'));
  const player = evaluatePair(c('K', 'diamonds'), c('K', 'clubs'));
  assert.equal(comparePair(player, dealer), 0);
});

test('四张牌固定只有三种两两分组方式', () => {
  assert.deepEqual(GROUPINGS, [
    [[0, 1], [2, 3]],
    [[0, 2], [1, 3]],
    [[0, 3], [1, 2]],
  ]);
});

test('同点点数牌在花色比较方式未确认前明确阻塞，不静默猜规则', () => {
  const a = evaluatePair(c('7'), c('6', 'hearts'));
  const b = evaluatePair(c('8'), c('5', 'clubs'));
  assert.throws(() => comparePair(a, b), UnresolvedRuleError);
});

test('两扑都是豹时识别为水鱼', () => {
  const hand = arrangeHand(
    [c('K'), c('K', 'hearts'), c('7'), c('7', 'hearts')],
    grouping
  );
  assert.equal(hand.isWaterFish, true);
  assert.equal(hand.bigPair.leopardRank, 'K');
  assert.equal(hand.smallPair.leopardRank, '7');
});

test('扁担庄家：闲家一扑赢一扑输，庄家胜', () => {
  const dealer = arrangeHand(
    [c('Q'), c('Q', 'hearts'), c('8'), c('2', 'hearts')],
    grouping
  );
  const player = arrangeHand(
    [c('K'), c('K', 'hearts'), c('7'), c('2', 'clubs')],
    grouping
  );
  assert.equal(compareWholeHand(player, dealer), 'dealer');
});

test('相同豹子时继续看第二扑，第二扑闲家更大则闲家胜', () => {
  const dealer = arrangeHand(
    [c('K', 'spades'), c('K', 'hearts'), c('7'), c('2', 'hearts')],
    grouping
  );
  const player = arrangeHand(
    [c('K', 'diamonds'), c('K', 'clubs'), c('8'), c('2', 'clubs')],
    grouping
  );
  assert.equal(compareWholeHand(player, dealer), 'player');
});

test('双方水鱼时庄家胜，闲家承担 4 倍', () => {
  const dealer = arrangeHand(
    [c('K'), c('K', 'hearts'), c('7'), c('7', 'hearts')],
    grouping
  );
  const player = arrangeHand(
    [c('Q'), c('Q', 'hearts'), c('8'), c('8', 'hearts')],
    grouping
  );
  assert.deepEqual(resolveSettlement({ type: 'water-fish', dealer, player }), {
    loser: 'player',
    multiplier: 4,
    reason: '庄家水鱼',
  });
});

test('只有闲家水鱼时庄家承担 4 倍', () => {
  const dealer = arrangeHand(
    [c('Q'), c('Q', 'hearts'), c('8'), c('2', 'hearts')],
    grouping
  );
  const player = arrangeHand(
    [c('K'), c('K', 'hearts'), c('7'), c('7', 'hearts')],
    grouping
  );

  assert.deepEqual(resolveSettlement({ type: 'water-fish', dealer, player }), {
    loser: 'dealer',
    multiplier: 4,
    reason: '闲家水鱼',
  });
});

test('开牌过后反攻：庄家认罚为 1 倍', () => {
  assert.deepEqual(resolveSettlement({ type: 'open-pass-counter-concede' }), {
    loser: 'dealer',
    multiplier: 1,
    reason: '开牌过后反攻，庄家认罚',
  });
});

test('开牌被杀后单扑反攻成功为庄家 4 倍', () => {
  const dealer = arrangeHand(
    [c('Q'), c('Q', 'hearts'), c('7'), c('2', 'hearts')],
    grouping
  );
  const player = arrangeHand(
    [c('K'), c('K', 'hearts'), c('6'), c('2', 'clubs')],
    grouping
  );
  assert.deepEqual(
    resolveSettlement({ type: 'open-kill-counter', dealer, player, pair: 'big' }),
    { loser: 'dealer', multiplier: 4, reason: '开牌单扑反攻成功' }
  );
});

test('密牌和强攻使用各自倍数', () => {
  const dealer = arrangeHand(
    [c('Q'), c('Q', 'hearts'), c('7'), c('2', 'hearts')],
    grouping
  );
  const player = arrangeHand(
    [c('K'), c('K', 'hearts'), c('8'), c('2', 'clubs')],
    grouping
  );

  assert.deepEqual(resolveSettlement({ type: 'closed-kill-counter', dealer, player }), {
    loser: 'dealer',
    multiplier: 4,
    reason: '密牌反攻成功',
  });
  assert.deepEqual(resolveSettlement({ type: 'attack', dealer, player }), {
    loser: 'dealer',
    multiplier: 3,
    reason: '强攻成功',
  });
});

