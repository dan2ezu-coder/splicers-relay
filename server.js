// SPLICERS relay — fără dependențe externe. Pornire: node server.js
const http = require('http');
const crypto = require('crypto');
const PORT = process.env.PORT || 8787;
const rooms = new Map();
const MAX_ROOMS = 300, MAX_PAYLOAD = 512 * 1024;

const server = http.createServer((req, res) => {
  res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8' });
  res.end('SPLICERS relay OK — camere active: ' + rooms.size);
});

function frame(str) {
  const p = Buffer.from(str, 'utf8'), n = p.length;
  let h;
  if (n < 126) h = Buffer.from([0x81, n]);
  else if (n < 65536) { h = Buffer.alloc(4); h[0] = 0x81; h[1] = 126; h.writeUInt16BE(n, 2); }
  else { h = Buffer.alloc(10); h[0] = 0x81; h[1] = 127; h.writeBigUInt64BE(BigInt(n), 2); }
  return Buffer.concat([h, p]);
}

function makeConn(socket, onMessage, onClose) {
  let buf = Buffer.alloc(0), parts = [], closed = false;
  const c = {
    alive: true,
    send(s) { if (!closed) { try { socket.write(frame(s)); } catch (e) {} } },
    close() { if (!closed) { closed = true; try { socket.end(); } catch (e) {} } },
  };
  function fail() { if (!closed) { closed = true; try { socket.destroy(); } catch (e) {} } onClose(); }
  socket.on('data', (d) => {
    buf = Buffer.concat([buf, d]);
    while (buf.length >= 2) {
      const fin = (buf[0] & 0x80) !== 0, op = buf[0] & 0x0f, masked = (buf[1] & 0x80) !== 0;
      let len = buf[1] & 0x7f, off = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (buf.length < 10) return; len = Number(buf.readBigUInt64BE(2)); off = 10; }
      if (len > MAX_PAYLOAD) return fail();
      const need = off + (masked ? 4 : 0) + len;
      if (buf.length < need) return;
      let payload = buf.slice(off + (masked ? 4 : 0), need);
      if (masked) { const m = buf.slice(off, off + 4); payload = Buffer.from(payload); for (let i = 0; i < payload.length; i++) payload[i] ^= m[i & 3]; }
      buf = buf.slice(need);
      if (op === 8) return fail();
      if (op === 9) { try { socket.write(Buffer.from([0x8a, 0])); } catch (e) {} continue; }
      if (op === 10) { c.alive = true; continue; }
      if (op === 1 || op === 0) {
        parts.push(payload);
        if (fin) { const s = Buffer.concat(parts).toString('utf8'); parts = []; onMessage(s); }
      }
    }
  });
  socket.on('close', fail);
  socket.on('error', fail);
  c.ping = () => { try { socket.write(Buffer.from([0x89, 0])); } catch (e) {} };
  return c;
}

server.on('upgrade', (req, socket) => {
  const u = new URL(req.url, 'http://x');
  const code = (u.searchParams.get('room') || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
  const role = u.searchParams.get('role');
  const key = req.headers['sec-websocket-key'];
  if (!key || !code || (role !== 'host' && role !== 'guest')) { socket.destroy(); return; }
  const acc = crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
  socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + acc + '\r\n\r\n');
  let room = rooms.get(code), me;
  const other = () => (room ? (role === 'host' ? room.guest : room.host) : null);
  me = makeConn(socket,
    (s) => { const o = other(); if (o) o.send(s); },
    () => {
      if (!room) return;
      const o = other();
      if (role === 'host') { if (rooms.get(code) === room) rooms.delete(code); if (o) { o.send('{"a":"gone"}'); o.close(); } }
      else if (room.guest === me) { room.guest = null; if (room.host) room.host.send('{"a":"gone"}'); }
    });
  if (role === 'host') {
    if (room && room.host) { me.send('{"a":"err","m":"Codul e deja folosit. Creează o cameră nouă."}'); me.close(); room = null; return; }
    if (rooms.size >= MAX_ROOMS) { me.send('{"a":"err","m":"Server plin. Încearcă mai târziu."}'); me.close(); room = null; return; }
    room = { host: me, guest: null }; rooms.set(code, room);
  } else {
    if (!room || !room.host) { me.send('{"a":"err","m":"Camera nu există. Verifică codul."}'); me.close(); room = null; return; }
    if (room.guest) { me.send('{"a":"err","m":"Camera e deja plină."}'); me.close(); room = null; return; }
    room.guest = me; me.send('{"a":"peer"}'); room.host.send('{"a":"peer"}');
  }
});

setInterval(() => { rooms.forEach((r) => { if (r.host) r.host.ping(); if (r.guest) r.guest.ping(); }); }, 25000);
server.listen(PORT, () => console.log('SPLICERS relay pe portul ' + PORT));
