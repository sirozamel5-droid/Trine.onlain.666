const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');
const { Pool } = require('pg');
const TelegramBot = require('node-telegram-bot-api');

const pool = process.env.DATABASE_URL
  ? new Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } })
  : null;

if (pool) {
  pool.query(`
    CREATE TABLE IF NOT EXISTS users (
      user_id TEXT PRIMARY KEY,
      name TEXT,
      balance INTEGER DEFAULT 0,
      frozen INTEGER DEFAULT 0
    )
  `).then(() => {
    return pool.query('ALTER TABLE users ADD COLUMN IF NOT EXISTS frozen INTEGER DEFAULT 0');
  }).catch(console.error);

  pool.query(`
    CREATE TABLE IF NOT EXISTS transactions (
      id SERIAL PRIMARY KEY,
      user_id TEXT,
      type TEXT,
      amount INTEGER,
      card TEXT,
      status TEXT DEFAULT 'pending',
      created_at TIMESTAMP DEFAULT NOW()
    )
  `).catch(console.error);
}

const app = express();
const server = http.createServer(app);
const io = new Server(server);

let bot = null;
if (process.env.BOT_TOKEN) {
  bot = new TelegramBot(process.env.BOT_TOKEN, { polling: true });

  bot.onText(/\/add (\S+) (\d+)/, async (msg, match) => {
    if (String(msg.from.id) !== String(process.env.ADMIN_ID)) return;
    const targetId = match[1];
    const amount = parseInt(match[2], 10);
    if (!pool) return bot.sendMessage(msg.chat.id, '❌ База даних не підключена.');
    const res = await pool.query('UPDATE users SET balance = balance + $1 WHERE user_id = $2 RETURNING balance', [amount, targetId]);
    if (res.rowCount > 0) {
      const bal = res.rows[0].balance;
      bot.sendMessage(msg.chat.id, '✅ Баланс ID ' + targetId + ' поповнено на +' + amount + ' ₴. Новий: ' + bal + ' ₴');
      io.to('user_' + targetId).emit('balanceUpdated', bal);
    } else {
      bot.sendMessage(msg.chat.id, '❌ ID ' + targetId + ' не знайдено.');
    }
  });
  bot.on('callback_query', async (query) => {
    if (String(query.from.id) !== String(process.env.ADMIN_ID)) return;
    if (!pool) return;

    const [action, txId] = query.data.split('_');
    const txRes = await pool.query('SELECT * FROM transactions WHERE id = $1', [txId]);
    if (!txRes.rowCount) return bot.answerCallbackQuery(query.id, { text: 'Заявку не знайдено' });

    const tx = txRes.rows[0];
    if (tx.status !== 'pending') {
      return bot.answerCallbackQuery(query.id, { text: 'Ця заявка вже оброблена!' });
    }

    if (action === 'depApprove') {
      await pool.query("UPDATE transactions SET status = 'approved' WHERE id = $1", [txId]);
      const uRes = await pool.query('UPDATE users SET balance = balance + $1 WHERE user_id = $2 RETURNING balance', [tx.amount, tx.user_id]);
      const newBal = uRes.rows[0]?.balance || 0;
      io.to('user_' + tx.user_id).emit('balanceUpdated', newBal);
      bot.sendMessage(tx.user_id, `✅ Ваше поповнення на ${tx.amount} ₴ підтверджено! Баланс: ${newBal} ₴`).catch(() => {});
      bot.editMessageText(`✅ Поповнення #${tx.id} на ${tx.amount} ₴ (ID: ${tx.user_id}) ЗАРАХОВАНО.`, {
        chat_id: query.message.chat.id, message_id: query.message.message_id
      });
    }

    if (action === 'depReject') {
      await pool.query("UPDATE transactions SET status = 'rejected' WHERE id = $1", [txId]);
      bot.sendMessage(tx.user_id, `❌ Заявку на поповнення ${tx.amount} ₴ відхилено.`).catch(() => {});
      bot.editMessageText(`❌ Поповнення #${tx.id} на ${tx.amount} ₴ (ID: ${tx.user_id}) ВІДХИЛЕНО.`, {
        chat_id: query.message.chat.id, message_id: query.message.message_id
      });
    }

    if (action === 'wdApprove') {
      await pool.query("UPDATE transactions SET status = 'approved' WHERE id = $1", [txId]);
      await pool.query('UPDATE users SET frozen = GREATEST(0, frozen - $1) WHERE user_id = $2', [tx.amount, tx.user_id]);
      bot.sendMessage(tx.user_id, `💸 Виплату ${tx.amount} ₴ на карту ${tx.card} виконано! Монети списано.`).catch(() => {});
      bot.editMessageText(`✅ Виплата #${tx.id} на ${tx.amount} ₴ (карта: ${tx.card}) ВИКОНАНА.`, {
        chat_id: query.message.chat.id, message_id: query.message.message_id
      });
    }

    if (action === 'wdReject') {
      await pool.query("UPDATE transactions SET status = 'rejected' WHERE id = $1", [txId]);
      const uRes = await pool.query(
        'UPDATE users SET frozen = GREATEST(0, frozen - $1), balance = balance + $1 WHERE user_id = $2 RETURNING balance',
        [tx.amount, tx.user_id]
      );
      const newBal = uRes.rows[0]?.balance || 0;
      io.to('user_' + tx.user_id).emit('balanceUpdated', newBal);
      bot.sendMessage(tx.user_id, `⚠️ Заявку на вивід ${tx.amount} ₴ відхилено. Монети повернуто (${newBal} ₴).`).catch(() => {});
      bot.editMessageText(`❌ Виплата #${tx.id} на ${tx.amount} ₴ ВІДХИЛЕНА. Монети повернуто.`, {
        chat_id: query.message.chat.id, message_id: query.message.message_id
      });
    }

    bot.answerCallbackQuery(query.id);
  });
}

app.use(express.static(__dirname));
app.use((req, res) => res.sendFile(path.join(__dirname, 'index.html')));
const rooms = {
  trinka: [
    { id: 't1', name: 'Пітьорік', suit: '❤️', players: 0, maxPlayers: 6, min: 5, max: 50 },
    { id: 't2', name: 'Двацуня', suit: '♦️', players: 0, maxPlayers: 6, min: 20, max: 200 },
    { id: 't3', name: 'Школота', suit: '♠️', players: 0, maxPlayers: 6, min: 2, max: 20 },
    { id: 't4', name: 'Пітьорік 2', suit: '♠️', players: 0, maxPlayers: 6, min: 5, max: 50 },
    { id: 't5', name: 'Чірік', suit: '♠️', players: 0, maxPlayers: 6, min: 10, max: 100 },
    { id: 't6', name: 'Мажорка', suit: '♦️', players: 0, maxPlayers: 6, min: 50, max: 500 },
    { id: 't7', name: 'Леська', suit: '♠️', players: 0, maxPlayers: 6, min: 200, max: 2000 },
    { id: 't8', name: 'Сало', suit: '♠️', players: 0, maxPlayers: 6, min: 500, max: 5000 },
    { id: 't9', name: 'Сотня', suit: '♠️', players: 0, maxPlayers: 6, min: 100, max: 1000 }
  ],
  blind: [
    { id: 'b1', name: 'Пітьорік', suit: '👁️', players: 0, maxPlayers: 6, min: 5, max: 50 },
    { id: 'b2', name: 'Чірік', suit: '👁️', players: 0, maxPlayers: 6, min: 10, max: 100 },
    { id: 'b3', name: 'Мажорка', suit: '👁️', players: 0, maxPlayers: 6, min: 50, max: 500 },
    { id: 'b4', name: 'Двацуня', suit: '👁️', players: 0, maxPlayers: 6, min: 20, max: 200 },
    { id: 'b5', name: 'Леська', suit: '👁️', players: 0, maxPlayers: 6, min: 200, max: 2000 },
    { id: 'b6', name: 'Школота', suit: '👁️', players: 0, maxPlayers: 6, min: 2, max: 20 }
  ],
  blackjack: [
    { id: 'bj1', name: "BJ П'ятірка", suit: '🃏', players: 0, maxPlayers: 6, min: 5, max: 200 },
    { id: 'bj2', name: 'BJ VIP', suit: '🃏', players: 0, maxPlayers: 6, min: 500, max: 5000 },
    { id: 'bj3', name: 'BJ Десятка', suit: '🃏', players: 0, maxPlayers: 6, min: 10, max: 1000 },
    { id: 'bj4', name: 'BJ Двадцятка', suit: '🃏', players: 0, maxPlayers: 6, min: 20, max: 800 },
    { id: 'bj5', name: 'BJ Мажорка', suit: '🃏', players: 0, maxPlayers: 6, min: 50, max: 1500 },
    { id: 'bj6', name: 'BJ Сотня', suit: '🃏', players: 0, maxPlayers: 6, min: 100, max: 2000 }
  ]
};

const SUITS = ['♣', '♦', '♥', '♠'];
const RANKS = [
  { r: '6', v: 6 }, { r: '7', v: 7 }, { r: '8', v: 8 }, { r: '9', v: 9 },
  { r: '10', v: 10 }, { r: 'J', v: 10 }, { r: 'Q', v: 10 }, { r: 'K', v: 10 }, { r: 'A', v: 11 }
];

function createDeck() {
  const deck = [];
  for (const s of SUITS) {
    for (const rank of RANKS) {
      deck.push({ rank: rank.r, suit: s, val: rank.v });
    }
  }
  return deck.sort(() => Math.random() - 0.5);
}

function calcTrinkaPoints(cards) {
  if (!cards || cards.length < 3) return 0;
  const hasJoker = cards.some(c => c.rank === '6' && c.suit === '♣');
  const nonJokers = cards.filter(c => !(c.rank === '6' && c.suit === '♣'));
  if (hasJoker) {
    const c1 = nonJokers[0];
    const c2 = nonJokers[1];
    if (c1.rank === 'A' && c2.rank === 'A') return 41;
    if (c1.rank === c2.rank) return c1.rank === '6' ? 36 : 30;
    return c1.suit === c2.suit ? c1.val + c2.val + 11 : Math.max(c1.val, c2.val) + 11;
  }
  if (cards[0].rank === cards[1].rank && cards[1].rank === cards[2].rank) {
    return cards[0].rank === 'A' ? 33 : (cards[0].rank === '6' ? 36 : 30);
  }
  if (cards.filter(c => c.rank === 'A').length === 2) return 22;
  let maxScore = 0;
  for (const s of SUITS) {
    let score = 0;
    for (const c of cards) {
      if (c.suit === s) score += c.val;
    }
    if (score > maxScore) maxScore = score;
  }
  return maxScore;
}

const chatHistory = [{ user: 'Система', text: 'Ласкаво просимо до TrineOnline!' }];
const liveTables = {};
const SEATS_ORDER = ['bottom', 'left-bot', 'left-top', 'top', 'right-top', 'right-bot'];

function getOrCreateTable(category, roomId) {
  const roomMeta = rooms[category] && rooms[category].find(r => r.id === roomId);
  if (!roomMeta) return null;
  if (!liveTables[roomId]) {
    liveTables[roomId] = {
      roomId: roomId, category: category, roomName: roomMeta.name, minBet: roomMeta.min, maxBet: roomMeta.max,
      pot: 0, currentBlindBet: roomMeta.min, phase: 'waiting', turnIndex: 0,
      turnTimer: null, timeLeft: 10, players: [], winner: null
    };
  }
  return liveTables[roomId];
}

function clearTableTimer(table) {
  if (table.turnTimer) {
    clearInterval(table.turnTimer);
    table.turnTimer = null;
  }
}

function startTurnTimer(table) {
  clearTableTimer(table);
  table.timeLeft = 10;
  const activePlayer = table.players[table.turnIndex];
  if (!activePlayer) return;
  io.to(table.roomId).emit('turnTimerTick', { activePlayerId: activePlayer.id, timeLeft: table.timeLeft });
  table.turnTimer = setInterval(() => {
    table.timeLeft -= 1;
    io.to(table.roomId).emit('turnTimerTick', { activePlayerId: activePlayer.id, timeLeft: table.timeLeft });
    if (table.timeLeft <= 0) {
      clearTableTimer(table);
      activePlayer.status = 'fold';
      activePlayer.badge = 'ЧАС ВИЙШОВ';
      advanceTurnOrFinish(table);
      broadcastTable(table.roomId);
    }
  }, 1000);
}

