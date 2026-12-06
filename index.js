const {
  default: makeWASocket,
  useMultiFileAuthState,
  DisconnectReason,
  fetchLatestBaileysVersion
} = require('@whiskeysockets/baileys');
const { GoogleGenerativeAI } = require('@google/generative-ai');
const { createClient } = require('@supabase/supabase-js');
const qrcode = require('qrcode-terminal');
const pino = require('pino');
const express = require('express');
const fs = require('fs');

const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_KEY;

if (!process.env.GEMINI_API_KEY || !process.env.SUPABASE_URL || !supabaseKey) {
  console.error('Faltan variables de entorno requeridas (GEMINI_API_KEY, SUPABASE_URL o clave de Supabase).');
  process.exit(1);
}

// === SUPABASE ===
const supabase = createClient(process.env.SUPABASE_URL, supabaseKey);
console.log('Supabase configurado correctamente.');

function limpiarNumero(jid = '') {
  return jid.replace(/@(s\.whatsapp\.net|lid)$/, '');
}

async function guardarMensaje(numero, nombre, pregunta, respuesta) {
  const ahora = new Date().toISOString();

  const { data: existe, error: errBuscar } = await supabase
    .from('usuarios')
    .select('total_mensajes')
    .eq('numero', numero)
    .maybeSingle();

  if (errBuscar) {
    throw new Error(`Error buscando usuario: ${errBuscar.message}`);
  }

  if (existe) {
    const { error: errUpdate } = await supabase
      .from('usuarios')
      .update({
        nombre,
        ultimo_mensaje: ahora,
        total_mensajes: (existe.total_mensajes || 0) + 1
      })
      .eq('numero', numero);

    if (errUpdate) {
      throw new Error(`Error actualizando usuario: ${errUpdate.message}`);
    }
  } else {
    const { error: errInsertUser } = await supabase
      .from('usuarios')
      .insert({
        numero,
        nombre,
        ultimo_mensaje: ahora,
        total_mensajes: 1
      });

    if (errInsertUser) {
      throw new Error(`Error insertando usuario: ${errInsertUser.message}`);
    }
  }

  const { error: errInsertMsg } = await supabase
    .from('mensajes')
    .insert({
      numero,
      mensaje_usuario: pregunta,
      respuesta_bot: respuesta
    });

  if (errInsertMsg) {
    throw new Error(`Error guardando mensaje: ${errInsertMsg.message}`);
  }

  console.log(`Guardado en Supabase: ${numero} -> ${pregunta}`);
}
// ==================

// === SERVIDOR WEB ===
const app = express();
app.get('/', (req, res) => res.send('Bot WhatsApp + Gemini + Supabase activo ✅'));

app.get('/datos', async (req, res) => {
  if (process.env.ADMIN_TOKEN && req.query.token !== process.env.ADMIN_TOKEN) {
    return res.status(401).json({ error: 'No autorizado' });
  }

  const { data: usuarios, error: errUsers } = await supabase
    .from('usuarios')
    .select('*')
    .order('ultimo_mensaje', { ascending: false })
    .limit(50);

  const { data: mensajes, error: errMsgs } = await supabase
    .from('mensajes')
    .select('*')
    .order('fecha', { ascending: false })
    .limit(50);

  if (errUsers || errMsgs) {
    return res.status(500).json({
      error: 'Error leyendo datos',
      detalle: errUsers?.message || errMsgs?.message
    });
  }

  res.json({ usuarios, mensajes });
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log('Servidor web activo en puerto ' + PORT));
// ====================

const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
const model = genAI.getGenerativeModel({
  model: 'gemini-3.8-flash',
  systemInstruction:
    'Eres un asistente amigable de WhatsApp. Responde corto, útil y en español.'
});

let isStarting = false;
let reconnectTimer = null;

function scheduleReconnect(delayMs = 3000) {
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    start();
  }, delayMs);
}

function clearAuth() {
  try {
    fs.rmSync('auth', { recursive: true, force: true });
  } catch (e) {
    console.error('Error al borrar carpeta auth:', e.message);
  }
}

async function start() {
  if (isStarting) return;
  isStarting = true;

  try {
    const { version } = await fetchLatestBaileysVersion();
    console.log('Usando version Baileys:', version);

    const { state, saveCreds } = await useMultiFileAuthState('auth');
    const sock = makeWASocket({
      version,
      auth: state,
      logger: pino({ level: 'silent' }),
      printQRInTerminal: false,
      browser: ['Bot Gemini', 'Chrome', '1.0'],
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
        isStarting = false;
        const code = lastDisconnect?.error?.output?.statusCode;
        console.log('Desconectado, codigo:', code);

        if (code === 405 || code === 401) {
          console.log('Borrando sesion corrupta...');
          clearAuth();
          scheduleReconnect(3000);
        } else if (code !== DisconnectReason.loggedOut) {
          scheduleReconnect(3000);
        } else {
          console.log('Sesion cerrada. Borra carpeta auth y vuelve a escanear');
        }
      } else if (connection === 'open') {
        isStarting = false;
        console.log('¡CONECTADO A WHATSAPP!');
      }
    });

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
      if (type !== 'notify') return;

      const msg = messages?.[0];
      if (!msg?.message || msg.key?.fromMe) return;

      const jid = msg.key.remoteJid;
      if (!jid || jid.endsWith('@g.us') || jid === 'status@broadcast') return;

      const texto = (
        msg.message.conversation ||
        msg.message.extendedTextMessage?.text ||
        ''
      ).trim();

      if (!texto) return;

      const numero = limpiarNumero(jid);
      const nombre = (msg.pushName || 'Sin nombre').trim() || 'Sin nombre';
      console.log(`Mensaje de ${nombre} (${numero}):`, texto);

      if (texto.toLowerCase() === '/historial') {
        const { data, error } = await supabase
          .from('mensajes')
          .select('mensaje_usuario, respuesta_bot')
          .eq('numero', numero)
          .order('fecha', { ascending: false })
          .limit(5);

        if (error) {
          console.error('Error en /historial:', error.message);
          await sock.sendMessage(jid, { text: 'No pude consultar tu historial en este momento.' });
          return;
        }

        if (!data || data.length === 0) {
          await sock.sendMessage(jid, { text: 'Aún no tienes mensajes en tu historial.' });
          return;
        }

        let txt = 'Tu historial:\n\n';
        data.reverse().forEach((h) => {
          txt += `Tu: ${h.mensaje_usuario}\nBot: ${h.respuesta_bot}\n---\n`;
        });

        await sock.sendMessage(jid, { text: txt });
        return;
      }

      try {
        await sock.sendPresenceUpdate('composing', jid);
        const result = await model.generateContent(texto);
        const respuesta = result.response.text()?.trim();
        await sock.sendPresenceUpdate('paused', jid);

        if (!respuesta) {
          await sock.sendMessage(jid, { text: 'No pude generar una respuesta ahorita.' });
          return;
        }

        try {
          await guardarMensaje(numero, nombre, texto, respuesta);
        } catch (dbErr) {
          console.error(dbErr.message);
        }

        await sock.sendMessage(jid, { text: respuesta });
      } catch (e) {
        console.error('Error Gemini:', e.message);
        try {
          await sock.sendPresenceUpdate('paused', jid);
          await sock.sendMessage(jid, {
            text: 'Perdón, ando fallando tantito, intenta de nuevo.'
          });
        } catch (_) {}
      }
    });
  } catch (err) {
    isStarting = false;
    console.error('Error en start():', err.message);
    scheduleReconnect(5000);
  }
}

process.on('unhandledRejection', (reason) => {
  console.error('Unhandled Rejection:', reason);
});

process.on('uncaughtException', (err) => {
  console.error('Uncaught Exception:', err);
});

start();
