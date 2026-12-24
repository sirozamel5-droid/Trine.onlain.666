const express = require('express');
const http = require('http');
const { Server } = require('socket.io');

const app = express();
const server = http.createServer(app);
const io = new Server(server);

app.use(express.static(__dirname));

const rooms = {};
let onlineCount = 0;

const SUITS = new Array('♠', '♥', '♦', '♣');
const RANKS = new Array(
    { name: '6', val: 6 }, { name: '7', val: 7 }, { name: '8', val: 8 },
    { name: '9', val: 9 }, { name: '10', val: 10 }, { name: 'J', val: 10 },
    { name: 'Q', val: 10 }, { name: 'K', val: 10 }, { name: 'A', val: 11 }
);

function createDeck() {
    let deck = new Array();
    for (let s of SUITS) {
        for (let r of RANKS) {
            deck.push({ suit: s, rank: r.name, val: r.val });
        }
    }
    return deck.sort(() => Math.random() - 0.5);
}

function calculatePoints(cards) {
    if (cards[0].rank === cards[1].rank && cards[1].rank === cards[2].rank) {
        return cards[0].rank === 'A' ? 33 : 30 + cards[0].val;
    }
    const aces = cards.filter(c => c.rank === 'A').length;
    if (aces === 2) return 22;

    let maxSuitSum = 0;
    for (let s of SUITS) {
        let sum = cards.filter(c => c.suit === s).reduce((acc, c) => acc + c.val, 0);
        if (sum > maxSuitSum) maxSuitSum = sum;
    }
    return maxSuitSum;
}

function getOrCreateRoom(roomId, ante = 5) {
    if (!rooms[roomId]) {
        rooms[roomId] = {
            id: roomId,
            ante: Number(ante) || 5,
            pot: 0,
            state: 'waiting',
            players: new Array(),
            turnIndex: 0,
            timeLeft: 10,
            timer: null,
            winner: null
        };
    }
    return rooms[roomId];
}

function startTurnTimer(roomId) {
    const room = rooms[roomId];
    if (!room) return;
    if (room.timer) clearInterval(room.timer);

    room.timeLeft = 10;
    const activePlayer = room.players[room.turnIndex];
    if (!activePlayer) return;

    io.to(roomId).emit('timerTick', {
        activeId: activePlayer.id,
        timeLeft: room.timeLeft
    });

    room.timer = setInterval(() => {
        room.timeLeft--;

        if (room.timeLeft <= 0) {
            clearInterval(room.timer);
            activePlayer.inGame = false;
            activePlayer.status = 'ЧАС ВИЙШОВ';
            checkGameOrNextTurn(roomId);
        } else {
            io.to(roomId).emit('timerTick', {
                activeId: activePlayer.id,
                timeLeft: room.timeLeft
            });
        }
    }, 1000);
}

