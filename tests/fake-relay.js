// A fake relay for the companion tests (test_companion_server.js, test_companion_own_server.js): a bare WebSocket server
// that answers Authenticate (the right key only) and ListRooms (rooms as given).
//   key     the Authenticate password it accepts
//   rooms   the RoomList it answers with
//   silent  never answers (a relay that is up but hung)
// close() drops every open connection first, so a client socket left open never holds up the await.
const crypto = require("crypto");
const http = require("http");

function fakeRelay({ key = "server-key", rooms = [{ room_name: "tts-commander", status: "Lobby" }], silent = false } = {}) {
  const srv = http.createServer((req, res) => { res.writeHead(426); res.end(); });
  const seen = [];
  srv.on("upgrade", (req, sock) => {
    const accept = crypto.createHash("sha1").update(`${req.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    sock.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    const send = (o) => {
      const b = Buffer.from(JSON.stringify(o));
      const head = b.length < 126 ? Buffer.from([0x81, b.length]) : Buffer.from([0x81, 126, b.length >> 8, b.length & 255]);
      sock.write(Buffer.concat([head, b]));
    };
    let buf = Buffer.alloc(0);
    sock.on("data", (d) => {
      buf = Buffer.concat([buf, d]);
      while (buf.length >= 2) {
        const op = buf[0] & 15;
        let len = buf[1] & 127, at = 2;
        if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); at = 4; }
        if (buf.length < at + 4 + len) return;
        const mask = buf.slice(at, at + 4), data = Buffer.from(buf.slice(at + 4, at + 4 + len));
        for (let i = 0; i < data.length; i++) data[i] ^= mask[i % 4];
        buf = buf.slice(at + 4 + len);
        if (op === 8) { sock.end(); return; }
        if (op !== 1 || silent) continue;
        const m = JSON.parse(data.toString("utf8"));
        seen.push(m);
        if (m.type === "Authenticate") send(m.password === key ? { type: "AuthResult", success: true } : { type: "AuthResult", success: false, error: "invalid key" });
        else if (m.type === "ListRooms") send({ type: "RoomList", rooms });
      }
    });
    sock.on("error", () => {});
  });
  return new Promise((done) => srv.listen(0, "127.0.0.1", () => done({ port: srv.address().port, seen, close: () => new Promise((c) => { srv.closeAllConnections?.(); srv.close(c); }) })));
}

module.exports = { fakeRelay };
