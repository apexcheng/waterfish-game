import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';

import { Server } from 'socket.io';

import type { ClientToServerEvents, RoomSession, ServerToClientEvents } from '../shared/room/protocol.js';
import { RoomManager } from './room.js';

type SocketData = { session?: RoomSession };

export function createGameServer() {
  const httpServer = createServer((request, response) => {
    if (request.url === '/health') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ ok: true }));
      return;
    }
    response.writeHead(404);
    response.end();
  });
  const io = new Server<ClientToServerEvents, ServerToClientEvents, Record<string, never>, SocketData>(httpServer, {
    cors: { origin: true, credentials: true },
  });
  const rooms = new RoomManager();

  const broadcast = (roomId: string) => {
    for (const session of rooms.sessions(roomId)) {
      io.to(session.token).emit('room:update', rooms.view(roomId, session.playerId));
    }
  };

  io.on('connection', (socket) => {
    const attach = (session: RoomSession) => {
      socket.data.session = session;
      socket.join(session.token);
    };

    socket.on('room:create', (input, reply) => {
      const result = rooms.createRoom(input.roomName, input.playerName);
      if (result.ok) {
        attach(result.session);
        broadcast(result.session.roomId);
      }
      reply(result);
    });

    socket.on('room:join', (input, reply) => {
      const result = rooms.joinRoom(input.roomId, input.playerName);
      if (result.ok) {
        attach(result.session);
        broadcast(result.session.roomId);
      }
      reply(result);
    });

    socket.on('room:resume', (session, reply) => {
      const result = rooms.resume(session);
      if (result.ok) {
        attach(result.session);
        broadcast(result.session.roomId);
      }
      reply(result);
    });

    socket.on('room:start', (reply) => {
      try {
        if (!socket.data.session) throw new Error('请先创建或加入房间。');
        rooms.start(socket.data.session);
        broadcast(socket.data.session.roomId);
        reply({ ok: true });
      } catch (error) {
        reply({ ok: false, error: error instanceof Error ? error.message : '开始牌局失败。' });
      }
    });

    socket.on('room:action', (action, reply) => {
      try {
        if (!socket.data.session) throw new Error('请先创建或加入房间。');
        rooms.dispatch(socket.data.session, action);
        broadcast(socket.data.session.roomId);
        reply({ ok: true });
      } catch (error) {
        reply({ ok: false, error: error instanceof Error ? error.message : '牌局操作失败。' });
      }
    });

    socket.on('disconnect', () => {
      const session = socket.data.session;
      if (!session) return;
      rooms.disconnect(session);
      broadcast(session.roomId);
    });
  });

  return { httpServer, io };
}

const isEntryPoint = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isEntryPoint) {
  const port = Number(process.env.WATERFISH_PORT || 3001);
  const { httpServer } = createGameServer();
  httpServer.listen(port, '0.0.0.0', () => {
    console.log(`Waterfish server listening on http://localhost:${port}`);
  });
}
