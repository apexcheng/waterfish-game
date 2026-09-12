import { randomBytes, randomUUID } from 'node:crypto';

import { createRound, dispatchRound, type RoundAction, type RoundState } from '../shared/game/state-machine.js';
import type { Card, Rank, Suit } from '../shared/game/types.js';
import { createRoundView } from '../shared/game/view.js';
import type { RoomReply, RoomSession, RoomView } from '../shared/room/protocol.js';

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

  constructor(private readonly deckFactory: () => Card[] = createDeck) {}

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
    };
    this.rooms.set(roomId, room);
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
    room.players.push(player);
    return this.success(room, player);
  }

  resume(session: RoomSession): RoomReply {
    const room = this.rooms.get(session.roomId);
    const player = room?.players.find((item) => item.id === session.playerId && item.token === session.token);
    if (!room || !player) return { ok: false, error: '房间身份已失效，请重新加入。' };
    player.connected = true;
    return this.success(room, player);
  }

  disconnect(session: RoomSession): void {
    const room = this.rooms.get(session.roomId);
    const player = room?.players.find((item) => item.id === session.playerId && item.token === session.token);
    if (player) player.connected = false;
  }

  start(session: RoomSession): void {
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
    for (const id of round.playerOrder) {
      round = dispatchRound(round, { type: 'DEAL', actorId: 'dealer', targetId: id, count: 4 });
    }
    room.round = round;
    room.status = 'playing';
  }

  dispatch(session: RoomSession, action: RoundAction): void {
    const { room, player } = this.requireSession(session);
    if (!room.round) throw new Error('牌局尚未开始。');
    room.round = dispatchRound(room.round, { ...action, actorId: player.id });
    if (room.round.phase === 'ROUND_END') room.status = 'waiting';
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
      round: room.round ? createRoundView(room.round, player.id) : undefined,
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
