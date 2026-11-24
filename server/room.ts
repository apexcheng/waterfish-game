import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { createRound, dispatchRound, type RoundAction, type RoundState } from '../shared/game/state-machine.js';
import { beginTableRound, recordTableAction, type TableHistory } from '../shared/game/table-history.js';
import type { Card, Rank, Suit } from '../shared/game/types.js';
import { createRoundView } from '../shared/game/view.js';
import type { ReactionKind, RoomReaction, RoomReply, RoomSession, RoomView } from '../shared/room/protocol.js';

const SUITS: readonly Suit[] = ['spades', 'hearts', 'clubs', 'diamonds'];
const RANKS: readonly Rank[] = ['A', '2', '3', '4', '5', '6', '7', '8', '9', '10', 'J', 'Q', 'K'];
const MAX_PLAYERS = 5;

type RoomPlayer = {
  id: string;
  name: string;
  token: string;
  connected: boolean;
};

type Room = {
  id: string;
  name: string;
  status: 'waiting' | 'playing';
  players: RoomPlayer[];
  history: TableHistory;
  round?: RoundState;
};

function cleanName(value: string, fallback: string): string {
  const name = value.trim().slice(0, 16);
  return name || fallback;
}

function createDeck(): Card[] {
  const deck = SUITS.flatMap((suit) => RANKS.map((rank) => ({ rank, suit })));
  for (let index = deck.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(Math.random() * (index + 1));
    [deck[index], deck[swapIndex]] = [deck[swapIndex], deck[index]];
  }
  return deck;
}

export class RoomManager {
  private readonly rooms = new Map<string, Room>();

  constructor(private readonly deckFactory: () => Card[] = createDeck, private readonly dataDirectory?: string) {
    if (!dataDirectory) return;
    mkdirSync(dataDirectory, { recursive: true, mode: 0o700 });
    for (const name of readdirSync(dataDirectory)) {
      if (!/^[0-9A-F]{6}\.json$/.test(name)) continue;
      const room: Room = JSON.parse(readFileSync(join(dataDirectory, name), 'utf8'));
      if (name !== `${room.id}.json` || !Array.isArray(room.players) || !Array.isArray(room.history)) {
        throw new Error(`房间存档格式错误：${name}`);
      }
      for (const player of room.players) player.connected = false;
      this.rooms.set(room.id, room);
    }
  }

  private save(room: Room): void {
    if (this.dataDirectory) {
      const path = join(this.dataDirectory, `${room.id}.json`);
      // Publish the new room only after the complete replacement file is on disk.
      try {
        writeFileSync(`${path}.tmp`, JSON.stringify(room), { mode: 0o600, flush: true });
        renameSync(`${path}.tmp`, path);
      } catch {
        throw new Error('房间进度保存失败，请检查磁盘后重试。');
      }
    }
    this.rooms.set(room.id, room);
  }

  createRoom(roomName: string, playerName: string): RoomReply {
    let roomId = '';
    do {
      roomId = randomBytes(3).toString('hex').toUpperCase();
    } while (this.rooms.has(roomId));

    const dealer: RoomPlayer = {
      id: 'dealer',
      name: cleanName(playerName, '庄家'),
      token: randomUUID(),
      connected: true,
    };
    const room: Room = {
      id: roomId,
      name: cleanName(roomName, '水鱼牌局'),
      status: 'waiting',
      players: [dealer],
      history: [],
    };
    this.save(room);
    return this.success(room, dealer);
  }

  joinRoom(rawRoomId: string, playerName: string): RoomReply {
    const room = this.rooms.get(rawRoomId.trim().toUpperCase());
    if (!room) return { ok: false, error: '房间不存在。' };
    if (room.status !== 'waiting') return { ok: false, error: '牌局已经开始，暂时不能加入。' };
    if (room.players.length >= MAX_PLAYERS) return { ok: false, error: `房间最多支持 ${MAX_PLAYERS} 名玩家。` };

    const player: RoomPlayer = {
      id: `p${room.players.length}`,
      name: cleanName(playerName, `闲家${room.players.length}`),
      token: randomUUID(),
      connected: true,
    };
    const next = { ...room, players: [...room.players, player] };
    this.save(next);
    return this.success(next, player);
  }

  resume(session: RoomSession): RoomReply {
    const room = this.rooms.get(session.roomId);
    const player = room?.players.find((item) => item.id === session.playerId && item.token === session.token);
    if (!room || !player) return { ok: false, code: 'invalid-session', error: '房间身份已失效，请重新加入。' };
    player.connected = true;
    return this.success(room, player);
  }

  disconnect(session: RoomSession): void {
    const room = this.rooms.get(session.roomId);
    const player = room?.players.find((item) => item.id === session.playerId && item.token === session.token);
    if (player) player.connected = false;
  }

  start(session: RoomSession, manual = false): void {
    const { room, player } = this.requireSession(session);
    if (player.id !== 'dealer') throw new Error('只有庄家可以开始新一局。');
    if (room.players.length < 2) throw new Error('至少需要一名闲家才能开始。');
    if (!room.players.every((item) => item.connected)) throw new Error('有玩家未连接，暂时不能开始。');
    if (room.round && room.round.phase !== 'ROUND_END') throw new Error('当前牌局尚未结束。');

    let round = createRound({
      dealerId: 'dealer',
      playerIds: room.players.filter((item) => item.id !== 'dealer').map((item) => item.id),
      deck: this.deckFactory(),
      closedMultiplier: 2,
    });
    if (!manual) {
      for (const id of round.playerOrder) {
        round = dispatchRound(round, { type: 'DEAL', actorId: 'dealer', targetId: id, count: 4 });
      }
    }
    this.save({ ...room, round, history: beginTableRound(room.history, round), status: 'playing' });
  }

  dispatch(session: RoomSession, action: RoundAction): void {
    const { room, player } = this.requireSession(session);
    if (!room.round) throw new Error('牌局尚未开始。');
    const submitted = { ...action, actorId: player.id };
    const next = dispatchRound(room.round, submitted);
    this.save({
      ...room,
      round: next,
      history: recordTableAction(room.history, room.round, submitted, next),
      status: next.phase === 'ROUND_END' ? 'waiting' : 'playing',
    });
  }

  reaction(session: RoomSession, kind: ReactionKind): RoomReaction {
    const { room, player } = this.requireSession(session);
    if (kind !== 'knock' && kind !== 'laugh' && kind !== 'nudge') throw new Error('未知的桌边互动。');
    return { roomId: room.id, playerId: player.id, kind };
  }

  view(roomId: string, playerId: string): RoomView {
    const room = this.rooms.get(roomId);
    const player = room?.players.find((item) => item.id === playerId);
    if (!room || !player) throw new Error('房间或玩家不存在。');
    return {
      id: room.id,
      name: room.name,
      status: room.status,
      selfId: player.id,
      players: room.players.map((item) => ({
        id: item.id,
        name: item.name,
        isDealer: item.id === 'dealer',
        connected: item.connected,
      })),
      history: room.history,
      round: room.round?.players[player.id] ? createRoundView(room.round, player.id) : undefined,
    };
  }

  sessions(roomId: string): RoomSession[] {
    const room = this.rooms.get(roomId);
    if (!room) return [];
    return room.players.map((player) => ({ roomId, playerId: player.id, token: player.token }));
  }

  private requireSession(session: RoomSession): { room: Room; player: RoomPlayer } {
    const room = this.rooms.get(session.roomId);
    const player = room?.players.find((item) => item.id === session.playerId && item.token === session.token);
    if (!room || !player) throw new Error('房间身份已失效。');
    if (!player.connected) throw new Error('当前玩家未连接。');
    return { room, player };
  }

  private success(room: Room, player: RoomPlayer): RoomReply {
    const session = { roomId: room.id, playerId: player.id, token: player.token };
    return { ok: true, session, room: this.view(room.id, player.id) };
  }
}
