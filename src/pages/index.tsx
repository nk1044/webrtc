import { useEffect, useRef, useState } from "react";
import type { Socket } from "socket.io-client";

// ===== WebRTC Service =====
class WebRTCService {
  private pc: RTCPeerConnection | null = null;
  private dataChannel: RTCDataChannel | null = null;
  private socket: Socket | null = null;
  private roomId: string = "";
  private onStatusChange: (status: string) => void = () => {};
  private onFileReceived: (file: { blob: Blob; name: string; type: string }) => void = () => {};
  private onConnectionReady: () => void = () => {};
  private receivedChunks: ArrayBuffer[] = [];
  private fileMetadata: { name: string; type: string; size: number } | null = null;
  private isInitiator: boolean = false;

  constructor(
    socket: Socket,
    roomId: string,
    isInitiator: boolean,
    onStatusChange: (status: string) => void,
    onFileReceived: (file: { blob: Blob; name: string; type: string }) => void,
    onConnectionReady: () => void
  ) {
    this.socket = socket;
    this.roomId = roomId;
    this.isInitiator = isInitiator;
    this.onStatusChange = onStatusChange;
    this.onFileReceived = onFileReceived;
    this.onConnectionReady = onConnectionReady;
    this.initPeerConnection();
  }

  private initPeerConnection() {
    this.pc = new RTCPeerConnection({
      iceServers: [
        { urls: "stun:stun.l.google.com:19302" },
        { urls: "stun:stun1.l.google.com:19302" }
      ]
    });

    // If initiator, create data channel immediately
    if (this.isInitiator) {
      this.createDataChannel();
    }

    this.pc.ondatachannel = (event) => {
      console.log("Received data channel from peer");
      this.dataChannel = event.channel;
      this.setupDataChannel(this.dataChannel);
    };

    this.pc.onicecandidate = (event) => {
      if (event.candidate && this.socket) {
        console.log("Sending ICE candidate");
        this.socket.emit("candidate", { roomId: this.roomId, candidate: event.candidate });
      }
    };

    this.pc.oniceconnectionstatechange = () => {
      const state = this.pc?.iceConnectionState;
      console.log("ICE connection state:", state);
      if (state === "connected") {
        this.onStatusChange("✅ Peer connected successfully!");
      } else if (state === "disconnected") {
        this.onStatusChange("⚠️ Connection lost");
      } else if (state === "failed") {
        this.onStatusChange("❌ Connection failed. Please refresh.");
      }
    };

    this.pc.onconnectionstatechange = () => {
      console.log("Connection state:", this.pc?.connectionState);
    };
  }

  private createDataChannel() {
    if (!this.pc) return;
    
    console.log("Creating data channel");
    this.dataChannel = this.pc.createDataChannel("file", {
      ordered: true
    });
    this.setupDataChannel(this.dataChannel);
  }

  private setupDataChannel(channel: RTCDataChannel) {
    channel.binaryType = "arraybuffer";
    
    channel.onopen = () => {
      console.log("✅ Data channel opened!");
      this.onStatusChange("✅ Ready to share files!");
      this.onConnectionReady();
    };

    channel.onclose = () => {
      console.log("Data channel closed");
      this.onStatusChange("⚠️ Data channel closed");
    };

    channel.onerror = (error) => {
      console.error("Data channel error:", error);
      this.onStatusChange("❌ Data channel error");
    };

    channel.onmessage = (e) => {
      if (typeof e.data === "string") {
        if (e.data.startsWith("METADATA:")) {
          this.fileMetadata = JSON.parse(e.data.substring(9));
          this.receivedChunks = [];
          this.onStatusChange(`📥 Receiving "${this.fileMetadata?.name}"...`);
        } else if (e.data === "EOF") {
          if (this.fileMetadata) {
            const blob = new Blob(this.receivedChunks, { type: this.fileMetadata.type });
            this.onFileReceived({
              blob,
              name: this.fileMetadata.name,
              type: this.fileMetadata.type
            });
            this.onStatusChange(`✅ File "${this.fileMetadata.name}" received!`);
            this.receivedChunks = [];
            this.fileMetadata = null;
          }
        }
      } else {
        this.receivedChunks.push(e.data);
      }
    };
  }

  async createOffer() {
    if (!this.pc) return null;
    console.log("Creating offer...");
    const offer = await this.pc.createOffer();
    await this.pc.setLocalDescription(offer);
    console.log("Offer created and set as local description");
    return offer;
  }

  async handleOffer(offer: RTCSessionDescriptionInit) {
    if (!this.pc) return null;
    console.log("Handling offer...");
    await this.pc.setRemoteDescription(new RTCSessionDescription(offer));
    const answer = await this.pc.createAnswer();
    await this.pc.setLocalDescription(answer);
    console.log("Answer created and set as local description");
    return answer;
  }

  async handleAnswer(answer: RTCSessionDescriptionInit) {
    if (!this.pc) return;
    console.log("Handling answer...");
    await this.pc.setRemoteDescription(new RTCSessionDescription(answer));
    console.log("Answer set as remote description");
  }

  async addIceCandidate(candidate: RTCIceCandidateInit) {
    try {
      if (this.pc && this.pc.remoteDescription) {
        await this.pc.addIceCandidate(new RTCIceCandidate(candidate));
        console.log("ICE candidate added");
      }
    } catch (err) {
      console.error("Error adding ICE candidate:", err);
    }
  }

  isDataChannelOpen(): boolean {
    return this.dataChannel?.readyState === "open";
  }

  async sendFile(file: File) {
    if (!this.dataChannel || this.dataChannel.readyState !== "open") {
      throw new Error("Connection not ready. Please wait for peer to connect.");
    }

    this.onStatusChange(`📤 Sending "${file.name}"...`);

    const metadata = {
      name: file.name,
      type: file.type,
      size: file.size
    };
    this.dataChannel.send(`METADATA:${JSON.stringify(metadata)}`);

    await new Promise(resolve => setTimeout(resolve, 100));

    const chunkSize = 16 * 1024;
    const buffer = await file.arrayBuffer();
    let offset = 0;

    while (offset < buffer.byteLength) {
      while (this.dataChannel.bufferedAmount > chunkSize * 8) {
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      
      const chunk = buffer.slice(offset, offset + chunkSize);
      this.dataChannel.send(chunk);
      offset += chunkSize;
    }

    while (this.dataChannel.bufferedAmount > 0) {
      await new Promise(resolve => setTimeout(resolve, 50));
    }

    this.dataChannel.send("EOF");
    this.onStatusChange(`✅ File "${file.name}" sent successfully!`);
  }

  destroy() {
    this.dataChannel?.close();
    this.pc?.close();
  }
}

// ===== Main Component =====
export default function Home() {
  const [connected, setConnected] = useState(false);
  const [roomId, setRoomId] = useState("");
  const [inputRoomId, setInputRoomId] = useState("");
  const [inRoom, setInRoom] = useState(false);
  const [peerCount, setPeerCount] = useState(0);
  const [connectionReady, setConnectionReady] = useState(false);
  const [receivedFiles, setReceivedFiles] = useState<Array<{ url: string; name: string; type: string }>>([]);
  const [sending, setSending] = useState(false);
  const [status, setStatus] = useState("Initializing...");
  const socketRef = useRef<Socket | null>(null);
  const webrtcRef = useRef<WebRTCService | null>(null);
  const isInitiatorRef = useRef(false);
  const pendingIceCandidates = useRef<RTCIceCandidateInit[]>([]);
  const currentRoomIdRef = useRef("");

  useEffect(() => {
    const initSocket = async () => {
      const { io } = await import("socket.io-client");
      socketRef.current = io({ path: "/api/connect" });

      socketRef.current.on("connect", () => {
        setConnected(true);
        setStatus("✅ Connected to server");
        
        const urlRoomId = window.location.hash.substring(1);
        if (urlRoomId) {
          setInputRoomId(urlRoomId);
          setTimeout(() => joinRoom(urlRoomId), 500);
        }
      });

      socketRef.current.on("room-joined", ({ roomId: joinedRoomId, peerCount: count }: { roomId: string; peerCount: number }) => {
        console.log("Room joined:", joinedRoomId, "Peer count:", count);
        setRoomId(joinedRoomId);
        currentRoomIdRef.current = joinedRoomId;
        setInRoom(true);
        setPeerCount(count);
        window.location.hash = joinedRoomId;

        // Create WebRTC service when joining room
        if (!webrtcRef.current && socketRef.current) {
          const socket = socketRef.current; // Ensure socket is not null in this scope
          webrtcRef.current = new WebRTCService(
            socket,
            joinedRoomId,
            isInitiatorRef.current,
            setStatus,
            handleFileReceived,
            () => setConnectionReady(true)
          );
        }

        if (count === 1) {
          setStatus("⏳ Waiting for peer to join...");
        } else if (count === 2) {
          setStatus("👤 Both peers present. Establishing connection...");
          // If we're the initiator and peer is already here, send offer
          if (isInitiatorRef.current) {
            setTimeout(async () => {
              if (webrtcRef.current && socketRef.current) {
                console.log("Sending offer as initiator...");
                const offer = await webrtcRef.current.createOffer();
                socketRef.current.emit("offer", { roomId: joinedRoomId, offer });
                setStatus("🔄 Connecting to peer...");
              }
            }, 1000);
          }
        }
      });

      socketRef.current.on("room-full", () => {
        setStatus("❌ Room is full (max 2 users)");
        alert("This room is full. Maximum 2 users allowed.");
        setInRoom(false);
      });

      socketRef.current.on("peer-joined", async ({ peerCount: count }: { peerCount: number }) => {
        console.log("Peer joined event, count:", count);
        setPeerCount(count);
        setStatus(`👤 Peer joined! Establishing connection...`);
        
        // If we're the initiator (first person in room), create offer
        if (isInitiatorRef.current && webrtcRef.current) {
          await new Promise(resolve => setTimeout(resolve, 1000));
          
          console.log("Sending offer to new peer...");
          const offer = await webrtcRef.current.createOffer();
          if (socketRef.current) {
            socketRef.current.emit("offer", { roomId: currentRoomIdRef.current, offer });
            setStatus("🔄 Connecting to peer...");
          }
        }
      });

      socketRef.current.on("peer-left", ({ peerCount: count }: { peerCount: number }) => {
        console.log("Peer left, count:", count);
        setPeerCount(count);
        setConnectionReady(false);
        setStatus(`👋 Peer left (${count} peer${count !== 1 ? 's' : ''})`);
        
        // Destroy current WebRTC connection
        if (webrtcRef.current) {
          webrtcRef.current.destroy();
          webrtcRef.current = null;
        }
        
        // Recreate WebRTC service for next connection
        if (currentRoomIdRef.current && socketRef.current) {
          webrtcRef.current = new WebRTCService(
            socketRef.current,
            currentRoomIdRef.current,
            isInitiatorRef.current,
            setStatus,
            handleFileReceived,
            () => setConnectionReady(true)
          );
        }
      });

      socketRef.current.on("offer", async ({ offer }: { offer: RTCSessionDescriptionInit }) => {
        console.log("Received offer");
        setStatus("📨 Received connection offer...");
        
        if (!webrtcRef.current && currentRoomIdRef.current) {
          if (socketRef.current) {
            webrtcRef.current = new WebRTCService(
              socketRef.current,
              currentRoomIdRef.current,
              false,
              setStatus,
              handleFileReceived,
              () => setConnectionReady(true)
            );
          }
        }
        
        const answer = await webrtcRef.current?.handleOffer(offer);
        console.log("Sending answer");
        if (socketRef.current) {
          socketRef.current.emit("answer", { roomId: currentRoomIdRef.current, answer });
        }
        setStatus("🔄 Connecting to peer...");

        // Process any pending ICE candidates
        for (const candidate of pendingIceCandidates.current) {
          await webrtcRef.current?.addIceCandidate(candidate);
        }
        pendingIceCandidates.current = [];
      });

      socketRef.current.on("answer", async ({ answer }: { answer: RTCSessionDescriptionInit }) => {
        console.log("Received answer");
        setStatus("📨 Connection accepted...");
        await webrtcRef.current?.handleAnswer(answer);
        
        // Process any pending ICE candidates
        for (const candidate of pendingIceCandidates.current) {
          await webrtcRef.current?.addIceCandidate(candidate);
        }
        pendingIceCandidates.current = [];
      });

      socketRef.current.on("candidate", async ({ candidate }: { candidate: RTCIceCandidateInit }) => {
        if (webrtcRef.current) {
          await webrtcRef.current.addIceCandidate(candidate);
        } else {
          pendingIceCandidates.current.push(candidate);
        }
      });

      socketRef.current.on("disconnect", () => {
        setConnected(false);
        setConnectionReady(false);
        setStatus("❌ Disconnected from server");
      });

      socketRef.current.on("reconnect", () => {
        setConnected(true);
        setStatus("✅ Reconnected to server");
        if (currentRoomIdRef.current && socketRef.current) {
          socketRef.current.emit("rejoin-room", currentRoomIdRef.current);
        }
      });
    };

    initSocket();

    return () => {
      webrtcRef.current?.destroy();
      socketRef.current?.disconnect();
    };
  }, []);

  const handleFileReceived = (file: { blob: Blob; name: string; type: string }) => {
    const url = URL.createObjectURL(file.blob);
    setReceivedFiles(prev => [...prev, { url, name: file.name, type: file.type }]);
  };

  const createRoom = () => {
    const newRoomId = Math.random().toString(36).substring(2, 10);
    isInitiatorRef.current = true;
    console.log("Creating room as initiator:", newRoomId);
    joinRoom(newRoomId);
  };

  const joinRoom = (id: string) => {
    if (!id.trim()) {
      alert("Please enter a room ID");
      return;
    }
    
    if (!socketRef.current) {
      alert("Not connected to server");
      return;
    }
    
    const trimmedId = id.trim();
    console.log("Joining room:", trimmedId, "As initiator:", isInitiatorRef.current);
    
    socketRef.current.emit("join-room", trimmedId);
  };

  const sendFile = async (file: File) => {
    if (!webrtcRef.current) {
      alert("Not connected to peer!");
      return;
    }

    if (!connectionReady) {
      alert("Connection not ready yet. Please wait for peer to connect.");
      return;
    }

    try {
      setSending(true);
      await webrtcRef.current.sendFile(file);
    } catch (error) {
      setStatus(`❌ Error: ${error instanceof Error ? error.message : 'Unknown error'}`);
      alert(error instanceof Error ? error.message : 'Failed to send file');
    } finally {
      setSending(false);
    }
  };

  const copyRoomLink = () => {
    const link = `${window.location.origin}${window.location.pathname}#${roomId}`;
    navigator.clipboard.writeText(link);
    alert("Room link copied to clipboard!");
  };

  return (
    <div className="min-h-screen flex flex-col items-center justify-center bg-gradient-to-br from-slate-900 via-gray-800 to-slate-900 text-white p-6">
      <div className="bg-slate-800/60 backdrop-blur-md p-8 rounded-2xl shadow-lg w-full max-w-lg border border-slate-700">
        <h1 className="text-3xl font-bold mb-4 text-center">
          ⚡ WebRTC File Share
        </h1>
        <p className="text-sm text-gray-400 text-center mb-6">{status}</p>

        {!inRoom ? (
          <div className="flex flex-col gap-4">
            <button
              disabled={!connected}
              onClick={createRoom}
              className={`px-6 py-3 rounded-lg font-semibold transition ${
                connected
                  ? "bg-blue-600 hover:bg-blue-500"
                  : "bg-gray-500 cursor-not-allowed"
              }`}
            >
              Create New Room
            </button>

            <div className="flex items-center gap-2">
              <div className="flex-1 h-px bg-gray-600"></div>
              <span className="text-sm text-gray-400">OR</span>
              <div className="flex-1 h-px bg-gray-600"></div>
            </div>

            <div className="flex gap-2">
              <input
                type="text"
                placeholder="Enter Room ID"
                value={inputRoomId}
                onChange={(e) => setInputRoomId(e.target.value)}
                onKeyPress={(e) => {
                  if (e.key === "Enter") {
                    isInitiatorRef.current = false;
                    joinRoom(inputRoomId);
                  }
                }}
                className="flex-1 px-4 py-2 bg-slate-700 border border-slate-600 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
              <button
                disabled={!connected || !inputRoomId.trim()}
                onClick={() => {
                  isInitiatorRef.current = false;
                  joinRoom(inputRoomId);
                }}
                className={`px-6 py-2 rounded-lg font-semibold transition ${
                  connected && inputRoomId.trim()
                    ? "bg-green-600 hover:bg-green-500"
                    : "bg-gray-500 cursor-not-allowed"
                }`}
              >
                Join
              </button>
            </div>
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            <div className="bg-slate-700/50 p-4 rounded-lg border border-slate-600">
              <div className="flex justify-between items-center mb-2">
                <span className="text-sm text-gray-400">Room ID:</span>
                <span className="font-mono font-bold text-blue-400">{roomId}</span>
              </div>
              <div className="flex justify-between items-center mb-2">
                <span className="text-sm text-gray-400">Connected Peers:</span>
                <span className="font-bold text-green-400">{peerCount}</span>
              </div>
              <div className="flex justify-between items-center mb-3">
                <span className="text-sm text-gray-400">Status:</span>
                <span className={`font-semibold ${connectionReady ? 'text-green-400' : 'text-yellow-400'}`}>
                  {connectionReady ? '✅ Ready' : '⏳ Connecting...'}
                </span>
              </div>
              <button
                onClick={copyRoomLink}
                className="w-full px-4 py-2 bg-blue-600 hover:bg-blue-500 rounded-lg font-semibold transition text-sm"
              >
                📋 Copy Room Link
              </button>
            </div>

            <label className={`flex flex-col items-center justify-center w-full h-32 border-2 border-dashed rounded-xl transition ${
              connectionReady && !sending
                ? 'border-gray-500 hover:bg-slate-700/40 cursor-pointer'
                : 'border-gray-700 bg-slate-700/20 cursor-not-allowed'
            }`}>
              <span className={connectionReady ? 'text-gray-300' : 'text-gray-500'}>
                📁 Choose a file to send
              </span>
              <span className="text-xs text-gray-500 mt-1">
                {connectionReady ? 'Any file format supported' : 'Wait for peer connection...'}
              </span>
              <input
                type="file"
                className="hidden"
                onChange={(e) => e.target.files && sendFile(e.target.files[0])}
                disabled={sending || !connectionReady}
              />
            </label>

            {sending && (
              <div className="text-sm text-gray-300 animate-pulse text-center">
                Sending file...
              </div>
            )}
          </div>
        )}

        {receivedFiles.length > 0 && (
          <div className="mt-8 border-t border-slate-700 pt-4">
            <h3 className="text-lg font-semibold mb-3">📥 Received Files</h3>
            <div className="flex flex-col gap-2">
              {receivedFiles.map((file, i) => (
                <a
                  key={i}
                  href={file.url}
                  download={file.name}
                  className="flex items-center justify-between p-3 bg-slate-700/50 rounded-lg hover:bg-slate-700 transition"
                >
                  <div className="flex flex-col">
                    <span className="text-sm font-medium text-blue-400">{file.name}</span>
                    <span className="text-xs text-gray-500">{file.type || 'Unknown type'}</span>
                  </div>
                  <span className="text-xs text-gray-400">⬇️ Download</span>
                </a>
              ))}
            </div>
          </div>
        )}
      </div>

      <footer className="mt-6 text-xs text-gray-500">
        Built with ❤️ using WebRTC + Socket.IO + Next.js
      </footer>
    </div>
  );
}