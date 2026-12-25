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
const io = new Server(server, { maxHttpBufferSize: 1e7 });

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

    const updateMsg = (text) => {
      if (query.message.photo || query.message.document) {
        return bot.editMessageCaption(text, { chat_id: query.message.chat.id, message_id: query.message.message_id });
      }
      return bot.editMessageText(text, { chat_id: query.message.chat.id, message_id: query.message.message_id });
    };

    if (action === 'depApprove') {
      await pool.query("UPDATE transactions SET status = 'approved' WHERE id = $1", [txId]);
      const uRes = await pool.query('UPDATE users SET balance = balance + $1 WHERE user_id = $2 RETURNING balance', [tx.amount, tx.user_id]);
      const newBal = uRes.rows[0]?.balance || 0;
      io.to('user_' + tx.user_id).emit('balanceUpdated', newBal);
      bot.sendMessage(tx.user_id, `✅ Ваше поповнення #${tx.id} на ${tx.amount} ₴ підтверджено! Баланс: ${newBal} ₴`).catch(() => {});
      updateMsg(`✅ Поповнення #${tx.id} на ${tx.amount} ₴ (ID: ${tx.user_id}) ЗАРАХОВАНО.`);
    }

    if (action === 'depReject') {
      await pool.query("UPDATE transactions SET status = 'rejected' WHERE id = $1", [txId]);
      bot.sendMessage(tx.user_id, `❌ Заявку на поповнення #${tx.id} (${tx.amount} ₴) відхилено.`).catch(() => {});
      updateMsg(`❌ Поповнення #${tx.id} на ${tx.amount} ₴ (ID: ${tx.user_id}) ВІДХИЛЕНО.`);
    }

    if (action === 'wdApprove') {
      await pool.query("UPDATE transactions SET status = 'approved' WHERE id = $1", [txId]);
      await pool.query('UPDATE users SET frozen = GREATEST(0, frozen - $1) WHERE user_id = $2', [tx.amount, tx.user_id]);
      bot.sendMessage(tx.user_id, `💸 Виплату #${tx.id} (${tx.amount} ₴) на карту ${tx.card} виконано!`).catch(() => {});
      updateMsg(`✅ Виплата #${tx.id} на ${tx.amount} ₴ (карта: ${tx.card}) ВИКОНАНА.`);
    }

    if (action === 'wdReject') {
      await pool.query("UPDATE transactions SET status = 'rejected' WHERE id = $1", [txId]);
      const uRes = await pool.query(
        'UPDATE users SET frozen = GREATEST(0, frozen - $1), balance = balance + $1 WHERE user_id = $2 RETURNING balance',
        [tx.amount, tx.user_id]
      );
      const newBal = uRes.rows[0]?.balance || 0;
      io.to('user_' + tx.user_id).emit('balanceUpdated', newBal);
      bot.sendMessage(tx.user_id, `⚠️ Заявку на вивід #${tx.id} (${tx.amount} ₴) відхилено. Кошти повернуто (${newBal} ₴).`).catch(() => {});
      updateMsg(`❌ Виплата #${tx.id} на ${tx.amount} ₴ ВІДХИЛЕНА. Кошти повернуто.`);
    }

    bot.answerCallbackQuery(query.id);
  });
}

app.use(express.static(__dirname));
app.use((req, res) => res.sendFile(path.join(__dirname, 'index.html')));

