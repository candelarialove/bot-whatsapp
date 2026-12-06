const { default: makeWASocket, useMultiFileAuthState, DisconnectReason } = require('@whiskeysockets/baileys');
const { GoogleGenerativeAI } = require('@google/generative-ai');
const qrcode = require('qrcode-terminal');
const pino = require('pino');
const express = require('express');

// === SERVIDOR WEB PARA RENDER FREE ===
const app = express();
app.get('/', (req, res) => res.send('Bot WhatsApp + Gemini activo ✅'));
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log('Servidor web activo en puerto ' + PORT));
// =====================================

const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
const model = genAI.getGenerativeModel({ model: "gemini-1.5-flash" });

let intentando = false;

async function start() {
  if (intentando) return;
  intentando = true;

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
      intentando = false;
      if (code !== DisconnectReason.loggedOut) {
        console.log('Reintentando en 5 segundos...');
        setTimeout(() => start(), 5000);
      } else {
        console.log('Sesion cerrada. Borra la carpeta auth en Render y vuelve a escanear');
      }
    } else if (connection === 'open') {
      console.log('¡CONECTADO A WHATSAPP!');
      intentando = false;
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
