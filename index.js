// === FIX PARA SUPABASE EN NODE - DEBE IR PRIMERO ===
const WebSocket = require('ws');
global.WebSocket = WebSocket;
// ====================================================

const { default: makeWASocket, useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion } = require('@whiskeysockets/baileys');
const { GoogleGenerativeAI } = require('@google/generative-ai');
const { createClient } = require('@supabase/supabase-js');
const qrcode = require('qrcode-terminal');
const pino = require('pino');
const express = require('express');
const fs = require('fs');

// === SUPABASE ===
const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
  realtime: { params: { eventsPerSecond: 1 } }
});
console.log('Supabase conectado:', process.env.SUPABASE_URL ? 'SI' : 'FALTA URL');

async function guardarMensaje(numero, nombre, pregunta, respuesta) {
  try {
    const { data: existe } = await supabase.from('usuarios').select('total_mensajes').eq('numero', numero).single();

    if (existe) {
      await supabase.from('usuarios').update({
        nombre: nombre,
        ultimo_mensaje: new Date().toISOString(),
        total_mensajes: existe.total_mensajes + 1
      }).eq('numero', numero);
    } else {
      await supabase.from('usuarios').insert({ numero, nombre, total_mensajes: 1 });
    }

    await supabase.from('mensajes').insert({
      numero,
      mensaje_usuario: pregunta,
      respuesta_bot: respuesta
    });
    console.log(`Guardado en Supabase: ${numero} -> ${pregunta}`);
  } catch (e) {
    console.log('Error guardando en Supabase:', e.message);
  }
}
// ==================

// === SERVIDOR WEB PARA RENDER ===
const app = express();
app.get('/', (req, res) => res.send('Bot WhatsApp + Gemini + Supabase activo ✅'));

app.get('/datos', async (req, res) => {
  const { data: usuarios } = await supabase.from('usuarios').select('*').order('ultimo_mensaje', { ascending: false }).limit(50);
  const { data: mensajes } = await supabase.from('mensajes').select('*').order('fecha', { ascending: false }).limit(50);
  res.json({ usuarios, mensajes });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log('Servidor web activo en puerto ' + PORT));
// =================================

const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
const model = genAI.getGenerativeModel({ model: "gemini-2.0-flash" });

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
      console.log('=== ESCANEA ESTE QR CON TU WHATSAPP ===');
      qrcode.generate(qr, { small: true });
    }
    if (connection === 'close') {
      const code = lastDisconnect?.error?.output?.statusCode;
      console.log('Desconectado, codigo:', code);
      if (code === 405 || code === 401) {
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

    const numero = msg.key.remoteJid.replace('@s.whatsapp.net', '');
    const nombre = msg.pushName || 'Sin nombre';
    console.log(`Mensaje de ${nombre} (${numero}):`, texto);

    if (texto.toLowerCase() === '/historial') {
      const { data } = await supabase.from('mensajes').select('*').eq('numero', numero).order('fecha', { ascending: false }).limit(5);
      let txt = 'Tu historial:\n\n';
      if (data) data.reverse().forEach(h => { txt += `Tu: ${h.mensaje_usuario}\nBot: ${h.respuesta_bot}\n---\n`; });
      await sock.sendMessage(msg.key.remoteJid, { text: txt });
      return;
    }

    try {
      const result = await model.generateContent(`Eres un asistente amigable de WhatsApp. Responde corto, útil y en español. Mensaje: ${texto}`);
      const respuesta = result.response.text();

      await guardarMensaje(numero, nombre, texto, respuesta);

      await sock.sendMessage(msg.key.remoteJid, { text: respuesta });
    } catch (e) {
      console.log('Error Gemini:', e.message);
      await sock.sendMessage(msg.key.remoteJid, { text: 'Perdón, ando fallando tantito, intenta de nuevo.' });
    }
  });
}

start();
