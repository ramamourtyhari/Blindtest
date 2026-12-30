const express = require('express'), http = require('http'), QR = require('qrcode');
const { Server } = require('socket.io');
const CATS = require('./categories');
const app = express(), srv = http.createServer(app), io = new Server(srv);
app.set('trust proxy', true);
app.get('/', (req, res) => res.sendFile(__dirname + '/index.html'));
app.get('/qr', async (req, res) => {
  const url = `${req.protocol}://${req.get('host')}/?salle=${encodeURIComponent(req.query.salle || '')}`;
  res.type('svg').send(await QR.toString(url, { type: 'svg' }));
});
const rooms = {};
const norm = s => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const rand = a => a[Math.floor(Math.random() * a.length)];
function dist(a, b) {
  let p = [...Array(b.length + 1).keys()];
  for (let i = 1; i <= a.length; i++) {
    const c = [i];
    for (let j = 1; j <= b.length; j++) c[j] = Math.min(p[j] + 1, c[j-1] + 1, p[j-1] + (a[i-1] !== b[j-1]));
    p = c;
  }
  return p[b.length];
}
function matches(said, artist) {
  const s = norm(said), a = norm(artist);
  if (` ${s} `.includes(` ${a} `)) return true;
  const x = s.replace(/ /g, ''), y = a.replace(/ /g, '');
  return y.length > 3 && dist(x, y) <= Math.floor(y.length / 4);
}
const scores = r => io.to(r.code).emit('scores', Object.values(r.players).sort((a, b) => b.score - a.score));
function finish(r, winner) {
  if (!r.round) return;
  if (winner && r.players[winner]) r.players[winner].score++;
  io.to(r.code).emit('fin', { artist: r.round.artist, title: r.round.title, winner: winner ? r.players[winner]?.name : null });
  r.round = null; scores(r);
}
io.on('connection', sock => {
  let room, me, host = false;
  sock.on('creer', ok => {
    const code = Math.random().toString(36).slice(2, 7).toUpperCase();
    room = rooms[code] = { code, players: {}, used: new Set() };
    host = true; sock.join(code); ok({ code, cats: Object.keys(CATS) });
  });
  sock.on('rejoindre', ({ code, name } = {}, ok) => {
    const r = rooms[String(code).toUpperCase()], n = String(name || '').trim().slice(0, 20);
    if (!r || !n) return ok(false);
    room = r; me = norm(n) || n; room.players[me] ||= { id: me, name: n, score: 0 };
    sock.join(r.code); ok(true); scores(r);
    if (r.round) sock.emit('manche', { cat: r.round.cat });
  });
  sock.on('lancer', async cats => {
    if (!host || room.loading) return;
    const pool = (Array.isArray(cats) ? cats : []).filter(c => Object.hasOwn(CATS, c));
    if (!pool.length) return sock.emit('erreur', 'Choisissez au moins une catégorie.');
    room.loading = true;
    try {
      for (let i = 0; i < 6; i++) {
        const cat = rand(pool), artist = rand(CATS[cat]);
        const res = await fetch('https://api.deezer.com/search?limit=40&q=' + encodeURIComponent(`artist:"${artist}"`));
        const { data = [] } = await res.json();
        const list = data.filter(t => t.preview && norm(t.artist.name) === norm(artist) && !room.used.has(t.id));
        if (!list.length) continue;
        const t = rand(list); room.used.add(t.id);
        room.round = { cat, artist, title: t.title };
        sock.emit('audio', t.preview);
        return io.to(room.code).emit('manche', { cat });
      }
      sock.emit('erreur', 'Aucun extrait trouvé, réessayez.');
    } catch { sock.emit('erreur', 'Deezer ne répond pas, réessayez.'); }
    finally { room.loading = false; }
  });
  sock.on('reponse', said => {
    if (!me || !room.round) return;
    const text = String(said).slice(0, 80);
    if (matches(text, room.round.artist)) return finish(room, me);
    io.to(room.code).emit('rate', { id: me, name: room.players[me].name, said: text });
  });
  sock.on('valider', id => host && finish(room, Object.hasOwn(room.players, id) ? id : null));
});
srv.listen(process.env.PORT || 3000, () => console.log('Blind test prêt'));
