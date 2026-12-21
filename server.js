const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(__dirname));
app.get('*', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));

const MAX_PLAYERS = 11;

const rooms = {
  '5': { name: 'Пітьорік', bet: 5, players: [], pot: 0, started: false },
  '10': { name: 'Чірік', bet: 10, players: [], pot: 0, started: false },
  '20': { name: 'Двадцятка VIP', bet: 20, players: [], pot: 0, started: false }
};

const suits = ['♠', '♣', '♥', '♦'];
const ranks = [
  { n: '6', v: 6 }, { n: '7', v: 7 }, { n: '8', v: 8 }, { n: '9', v: 9 },
  { n: '10', v: 10 }, { n: 'В', v: 10 }, { n: 'Д', v: 10 }, { n: 'К', v: 10 }, { n: 'Т', v: 11 }
];

function createDeck() {
  const deck = [];
  suits.forEach(s => ranks.forEach(r => deck.push({ s, n: r.n, v: r.v })));
  return deck.sort(() => Math.random() - 0.5);
}

function calcScore(h) {
  if (h[0].n === h[1].n && h[1].n === h[2].n) return h[0].n === '6' ? 36 : h[0].v * 3;
  const m = { '♠': 0, '♣': 0, '♥': 0, '♦': 0 };
  h.forEach(c => m[c.s] += c.v);
  return Math.max(...Object.values(m));
}

function broadcastLobby() {
  io.emit('lobbyUpdate', {
    online: io.engine.clientsCount,
    counts: { '5': rooms['5'].players.length, '10': rooms['10'].players.length, '20': rooms['20'].players.length }
  });
}

function startRound(roomId) {
  const r = rooms[roomId];
  if (r.players.length < 2) {
    r.started = false;
    io.to(roomId).emit('waiting', `Очікуємо ще гравців (${r.players.length}/${MAX_PLAYERS})...`);
    return;
  }
  r.started = true;
  r.pot = r.bet * r.players.length;
  const deck = createDeck();

  r.players.forEach((p, idx) => {
    p.hand = [deck[idx * 3], deck[idx * 3 + 1], deck[idx * 3 + 2]];
    p.score = calcScore(p.hand);
    p.folded = false;
    p.readyToShow = false;
    io.to(p.id).emit('roundStart', {
      pot: r.pot,
      hand: p.hand,
      score: p.score,
      opponents: r.players.filter(x => x.id !== p.id).map(x => ({ id: x.id, name: x.name, folded: false }))
    });
  });
}

function finishRound(roomId) {
  const r = rooms[roomId];
  const active = r.players.filter(p => !p.folded);
  let msg = '';
  let winnerId = null;

  if (active.length === 1) {
    winnerId = active[0].id;
    msg = `Переміг ${active[0].name}! Забрав банк ${r.pot} 🪙`;
  } else {
    active.sort((a, b) => b.score - a.score);
    if (active[0].score > active[1].score) {
      winnerId = active[0].id;
      msg = `Переміг ${active[0].name} (${active[0].score} очок)! Виграш: ${r.pot} 🪙`;
    } else {
      msg = `Свара / Нічия (${active[0].score} очок)! Ставки повернуто.`;
    }
  }

  io.to(roomId).emit('roundEnd', {
    msg,
    winnerId,
    pot: r.pot,
    bet: r.bet,
    isDraw: !winnerId,
    players: r.players.map(p => ({ id: p.id, name: p.name, hand: p.hand, score: p.score, folded: p.folded }))
  });

  r.started = false;
  setTimeout(() => {
    if (r.players.length >= 2) startRound(roomId);
  }, 4500);
}

io.on('connection', (socket) => {
  broadcastLobby();

  socket.on('joinRoom', ({ roomId, userName }) => {
    const r = rooms[roomId];
    if (!r || r.players.length >= MAX_PLAYERS) return socket.emit('err', 'Кімната заповнена (11/11)!');
    socket.join(roomId);
    socket.roomId = roomId;
    r.players.push({ id: socket.id, name: userName || 'Гравець', hand: [], score: 0, folded: false });
    broadcastLobby();

    if (!r.started && r.players.length >= 2) {
      startRound(roomId);
    } else if (!r.started) {
      socket.emit('waiting', `Очікуємо ще гравців (1/${MAX_PLAYERS})...`);
    } else {
      socket.emit('waiting', `Зачекайте завершення роздачі (за столом ${r.players.length}/${MAX_PLAYERS})...`);
    }
  });

  socket.on('fold', () => {
    const r = rooms[socket.roomId];
    if (!r || !r.started) return;
    const p = r.players.find(x => x.id === socket.id);
    if (p) p.folded = true;
    const active = r.players.filter(x => !x.folded);
    if (active.length <= 1) {
      finishRound(socket.roomId);
    } else if (active.every(x => x.readyToShow)) {
      finishRound(socket.roomId);
    } else {
      socket.emit('waiting', 'Ви скинули карти. Чекаємо інших...');
    }
  });

  socket.on('show', () => {
    const r = rooms[socket.roomId];
    if (!r || !r.started) return;
    const p = r.players.find(x => x.id === socket.id);
    if (p) p.readyToShow = true;
    const active = r.players.filter(x => !x.folded);
    const readyCount = active.filter(x => x.readyToShow).length;
    if (readyCount === active.length) {
      finishRound(socket.roomId);
    } else {
      socket.emit('waiting', `Готові розкритися: ${readyCount} з ${active.length} гравців...`);
    }
  });

  const leave = () => {
    const roomId = socket.roomId;
    const r = rooms[roomId];
    if (!r) return;
    r.players = r.players.filter(x => x.id !== socket.id);
    socket.leave(roomId);
    socket.roomId = null;
    broadcastLobby();
    if (r.started && r.players.filter(x => !x.folded).length <= 1) {
      finishRound(roomId);
    }
  };

  socket.on('leaveRoom', leave);
  socket.on('disconnect', () => { leave(); broadcastLobby(); });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`Server running on ${PORT}`));

