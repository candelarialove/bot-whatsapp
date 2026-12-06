const { default: makeWASocket, useMultiFileAuthState, DisconnectReason } = require('@whiskeysockets/baileys');
const { GoogleGenerativeAI } = require('@google/generative-ai');
const qrcode = require('qrcode-terminal');
const pino = require('pino');
const express = require('express');

// Esto es para que Render no diga "No open ports"
const app = express();
app.get('/', (req, res) => res.send('Bot WhatsApp + Gemini activo ✅'));
app.listen(process.env.PORT || 3000, () => console.log('Servidor web activo'));

const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
const model = genAI.getGenerativeModel({ model: "gemini-1.5-flash" });

async function start() {
  const { state, saveCreds } = await useMultiFileAuthState('auth');
  const sock = makeWASocket({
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
      console.log('=== ESCANEA ESTE QR CON TU WHATSAPP ===');
      qrcode.generate(qr, { small: true });
    }
    if (connection === 'close') {
      const code = lastDisconnect?.error?.output?.statusCode;
      console.log('Desconectado, codigo:', code);
      if (code !== DisconnectReason.loggedOut) {
        console.log('Reintentando en 3 segundos...');
        setTimeout(() => start(), 3000);
      } else {
        console.log('Sesion cerrada, borra la carpeta auth y vuelve a escanear');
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

    console.log('Mensaje recibido:', texto);
    try {
      const result = await model.generateContent(`Eres un asistente amigable de WhatsApp. Responde corto y en español. Mensaje: ${texto}`);
      const respuesta = result.response.text();
      await sock.sendMessage(msg.key.remoteJid, { text: respuesta });
    } catch (e) {
      console.log('Error Gemini:', e.message);
      await sock.sendMessage(msg.key.remoteJid, { text: 'Perdón, ando fallando tantito, intenta de nuevo.' });
    }
  });
}

start();
