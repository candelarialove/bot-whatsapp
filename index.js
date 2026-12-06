const { default: makeWASocket, useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion } = require('@whiskeysockets/baileys');
const { GoogleGenerativeAI } = require('@google/generative-ai');
const qrcode = require('qrcode-terminal');
const pino = require('pino');
const express = require('express');
const fs = require('fs');

const app = express();
app.get('/', (req, res) => res.send('Bot WhatsApp + Gemini activo ✅'));
app.listen(process.env.PORT || 3000, () => console.log('Servidor web activo'));

const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
const model = genAI.getGenerativeModel({ model: "gemini-1.5-flash" });

async function start() {
  const { version } = await fetchLatestBaileysVersion();
  console.log('Usando version Baileys:', version);

  const { state, saveCreds } = await useMultiFileAuthState('auth');
  const sock = makeWASocket({
    version,
    auth: state,
    logger: pino({ level: 'silent' }),
    printQRInTerminal: false,
    browser: ["Bot Gemini", "Chrome", "1.0"],
    syncFullHistory: false
  });

  sock.ev.on('creds.update', saveCreds);

  sock.ev.on('connection.update', (update) => {
    const { connection, lastDisconnect, qr } = update;
    if (qr) {
      console.log('=== ESCANEA ESTE QR ===');
      qrcode.generate(qr, { small: true });
    }
    if (connection === 'close') {
      const code = lastDisconnect?.error?.output?.statusCode;
      console.log('Desconectado, codigo:', code);
      // 405 y 401 = sesion corrupta, hay que borrarla
      if (code === 405 || code === 401) {
        console.log('Borrando sesion corrupta...');
        try { fs.rmSync('auth', { recursive: true, force: true }); } catch(e) {}
        setTimeout(() => start(), 3000);
      } else if (code !== DisconnectReason.loggedOut) {
        setTimeout(() => start(), 3000);
      }
    } else if (connection === 'open') {
      console.log('¡CONECTADO A WHATSAPP!');
    }
  });

  sock.ev.on('messages.upsert', async ({ messages }) => {
    const msg = messages[0];
    if (!msg.message || msg.key.fromMe) return;
    const texto = msg.message.conversation || msg.message.extendedTextMessage?.text;
    if (!texto) return;
    try {
      const result = await model.generateContent(`Eres un asistente amigable de WhatsApp. Responde corto y en español. Mensaje: ${texto}`);
      await sock.sendMessage(msg.key.remoteJid, { text: result.response.text() });
    } catch (e) {
      console.log('Error Gemini:', e.message);
    }
  });
}

start();
