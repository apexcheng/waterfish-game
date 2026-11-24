import type { RoundAction } from '../game/state-machine.js';
import type { TableHistory } from '../game/table-history.js';
import type { ClientRoundState } from '../game/view.js';

export type RoomPlayerView = {
  id: string;
  name: string;
  isDealer: boolean;
  connected: boolean;
};

export type RoomView = {
  id: string;
  name: string;
  status: 'waiting' | 'playing';
  selfId: string;
  players: RoomPlayerView[];
  history: TableHistory;
  round?: ClientRoundState;
};

export type ReactionKind = 'knock' | 'laugh' | 'nudge';
export type RoomReaction = { roomId: string; playerId: string; kind: ReactionKind };

export type RoomSession = {
  roomId: string;
  playerId: string;
  token: string;
};

export type RoomSuccess = { ok: true; session: RoomSession; room: RoomView };
export type RoomFailure = { ok: false; error: string; code?: 'invalid-session' };
export type RoomReply = RoomSuccess | RoomFailure;
export type ActionReply = { ok: true } | RoomFailure;

export type ClientToServerEvents = {
  'room:create': (input: { roomName: string; playerName: string }, reply: (result: RoomReply) => void) => void;
  'room:join': (input: { roomId: string; playerName: string }, reply: (result: RoomReply) => void) => void;
  'room:resume': (session: RoomSession, reply: (result: RoomReply) => void) => void;
  'room:start': (reply: (result: ActionReply) => void) => void;
  'room:start-manual': (reply: (result: ActionReply) => void) => void;
  'room:action': (action: RoundAction, reply: (result: ActionReply) => void) => void;
  'room:reaction': (kind: ReactionKind, reply: (result: ActionReply) => void) => void;
};

export type ServerToClientEvents = {
  'room:update': (room: RoomView) => void;
  'room:reaction': (reaction: RoomReaction) => void;
  'room:error': (message: string) => void;
};
