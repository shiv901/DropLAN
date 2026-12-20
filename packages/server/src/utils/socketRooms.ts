import type { Server as SocketIOServer } from 'socket.io';

export const RENDERER_ROOM = 'renderer';
export const AUTH_PHONES_ROOM = 'phones-auth';

/**
 * Emit to specific room(s) when Socket.IO room routing is present,
 * falling back to `io.emit` for minimal unit-test mocks.
 */
export function emitToRooms(
  io: SocketIOServer,
  rooms: string | string[],
  event: string,
  payload: unknown
): void {
  if (typeof (io as { to?: unknown }).to !== 'function') {
    io.emit(event, payload);
    return;
  }
  io.to(rooms).emit(event, payload);
}
