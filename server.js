
const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

// Віддаємо файли з папки public
app.use(express.static(path.join(__dirname, 'public')));

// Підключення гравців онлайн
io.on('connection', (socket) => {
  console.log('Гравець підключився:', socket.id);

  socket.on('disconnect', () => {
    console.log('Гравець відключився:', socket.id);
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Сервер запущено на порту ${PORT}`);
});
