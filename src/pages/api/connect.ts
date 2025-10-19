import { Server, Socket } from "socket.io";
import type { NextApiRequest, NextApiResponse } from "next";
import type { Server as HTTPServer } from "http";
import type { Socket as NetSocket } from "net";

export const config = {
  api: {
    bodyParser: false,
  },
};

interface SocketServer extends HTTPServer {
  io?: Server;
}

interface SocketWithServer extends NetSocket {
  server: SocketServer;
}

interface NextApiResponseWithSocket extends NextApiResponse {
  socket: SocketWithServer;
}

interface Room {
  id: string;
  sockets: Set<string>;
  createdAt: number;
}

interface SocketWithRoom extends Socket {
  roomId?: string;
}

const rooms = new Map<string, Room>();
const MAX_ROOM_SIZE = 2;

export default function SocketHandler(req: NextApiRequest, res: NextApiResponseWithSocket) {
  if (!res.socket.server.io) {
    const io = new Server(res.socket.server, {
      path: "/api/connect",
      cors: {
        origin: "*",
        methods: ["GET", "POST"]
      },
      pingTimeout: 60000,
      pingInterval: 25000
    });

    io.on("connection", (socket) => {
      console.log("🟢 New client connected:", socket.id);

      socket.on("join-room", (roomId: string) => {
        if (!roomId || typeof roomId !== "string") {
          socket.emit("error", { message: "Invalid room ID" });
          return;
        }

        let room = rooms.get(roomId);

        if (!room) {
          room = {
            id: roomId,
            sockets: new Set(),
            createdAt: Date.now()
          };
          rooms.set(roomId, room);
          console.log(`📦 Room created: ${roomId}`);
        }

        if (room.sockets.size >= MAX_ROOM_SIZE) {
          console.log(`❌ Room ${roomId} is full`);
          socket.emit("room-full");
          return;
        }

        socket.join(roomId);
        room.sockets.add(socket.id);
        (socket as SocketWithRoom).roomId = roomId;

        console.log(`✅ Socket ${socket.id} joined room ${roomId} (${room.sockets.size}/${MAX_ROOM_SIZE})`);

        socket.emit("room-joined", {
          roomId,
          peerCount: room.sockets.size
        });

        socket.to(roomId).emit("peer-joined", {
          peerCount: room.sockets.size
        });
      });

      socket.on("rejoin-room", (roomId: string) => {
        if (!roomId || typeof roomId !== "string") return;
        
        const room = rooms.get(roomId);
        if (room && room.sockets.size < MAX_ROOM_SIZE) {
          socket.join(roomId);
          room.sockets.add(socket.id);
          (socket as SocketWithRoom).roomId = roomId;
          
          console.log(`🔄 Socket ${socket.id} rejoined room ${roomId}`);
          
          socket.emit("room-joined", {
            roomId,
            peerCount: room.sockets.size
          });
          
          socket.to(roomId).emit("peer-joined", {
            peerCount: room.sockets.size
          });
        }
      });

      socket.on("offer", (data: { roomId: string; offer: RTCSessionDescriptionInit }) => {
        if (!data.roomId) return;
        console.log(`📤 Forwarding offer in room ${data.roomId}`);
        socket.to(data.roomId).emit("offer", { offer: data.offer });
      });

      socket.on("answer", (data: { roomId: string; answer: RTCSessionDescriptionInit }) => {
        if (!data.roomId) return;
        console.log(`📥 Forwarding answer in room ${data.roomId}`);
        socket.to(data.roomId).emit("answer", { answer: data.answer });
      });

      socket.on("candidate", (data: { roomId: string; candidate: RTCIceCandidateInit }) => {
        if (!data.roomId) return;
        socket.to(data.roomId).emit("candidate", { candidate: data.candidate });
      });

      socket.on("disconnect", () => {
        const roomId = (socket as SocketWithRoom).roomId;
        console.log("🔴 Client disconnected:", socket.id);

        if (roomId) {
          const room = rooms.get(roomId);
          if (room) {
            room.sockets.delete(socket.id);
            console.log(`👋 Socket ${socket.id} left room ${roomId} (${room.sockets.size} remaining)`);

            socket.to(roomId).emit("peer-left", {
              peerCount: room.sockets.size
            });

            if (room.sockets.size === 0) {
              rooms.delete(roomId);
              console.log(`🗑️ Room ${roomId} deleted (empty)`);
            }
          }
        }
      });
    });

    // Cleanup old empty rooms every 5 minutes
    setInterval(() => {
      const now = Date.now();
      const ONE_HOUR = 60 * 60 * 1000;
      
      for (const [roomId, room] of rooms.entries()) {
        if (room.sockets.size === 0 && (now - room.createdAt) > ONE_HOUR) {
          rooms.delete(roomId);
          console.log(`🧹 Cleaned up old room: ${roomId}`);
        }
      }
    }, 5 * 60 * 1000);

    (res.socket).server.io = io;
    console.log("✅ Socket.IO server initialized");
  } else {
    console.log("⚙️ Socket.IO server already running");
  }

  res.end();
}