const WebSocket = require('ws');
global.WebSocket = WebSocket;

const { default: makeWASocket, useMultiFileAuthState, fetchLatestBaileysVersion } = require('@whiskeysockets/baileys');
const pino = require('pino');
const express = require('express');
const { createClient } = require('@supabase/supabase-js');

const app = express();
app.get('/', (req, res) => res.send('Bot activo'));
const PORT = process.env.PORT || 10000;
app.listen(PORT, () => console.log('Server en ' + PORT));

const GEMINI_KEY = process.env.GEMINI_API_KEY;
const SUPABASE_KEY = process.env.SUPABASE_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY;
const supabase = createClient(process.env.SUPABASE_URL, SUPABASE_KEY);

async function getProductos() {
  const { data } = await supabase.from('productos').select('*');
  return data || [];
}
async function guardarCliente(telefono) {
  await supabase.from('clientes').upsert({ telefono: telefono }, { onConflict: 'telefono' });
}
async function guardarPedido(telefono, producto, mensaje) {
  await supabase.from('pedidos').insert({ telefono: telefono, producto: producto, mensaje: mensaje });
}

async function preguntarIA(texto) {
  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${GEMINI_KEY}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: `Eres un bot de WhatsApp chido, mexicano, hablas como compa, responde corto y divertido. Pregunta: ${texto}` }] }]
      })
    });
    const data = await res.json();
    return data.candidates?.[0]?.content?.parts?.[0]?.text || 'No te entendí wey, repítemelo';
  } catch (e) {
    console.log('Error IA:', e);
    return 'Se me fue la señal un toque, inténtalo de nuevo';
  }
}

async function startBot() {
  const { state, saveCreds } = await useMultiFileAuthState('auth_baileys');
  const { version } = await fetchLatestBaileysVersion();
  const sock = makeWASocket({
    version,
    auth: state,
    logger: pino({ level: 'silent' }),
    printQRInTerminal: false,
    browser: ['Bot Render', 'Chrome', '1.0.0'],
    syncFullHistory: false,
    markOnlineOnConnect: false
  });

  sock.ev.on('creds.update', saveCreds);

  // Si no está vinculado, pide código de emparejamiento
  if (!sock.authState.creds.registered) {
    const phoneNumber = process.env.PHONE_NUMBER;
    if (phoneNumber) {
      setTimeout(async () => {
        try {
          const code = await sock.requestPairingCode(phoneNumber);
          console.log('=== CODIGO DE VINCULACION ===');
          console.log(code);
          console.log('=============================');
        } catch (e) {
          console.log('Error pidiendo codigo:', e);
        }
      }, 3000);
    }
  }

  sock.ev.on('connection.update', (update) => {
    const { connection } = update;
    if (connection === 'open') console.log('Conectado!');
  });

  sock.ev.on('messages.upsert', async ({ messages }) => {
    const msg = messages[0];
    if (!msg.message || msg.key.fromMe) return;
    const from = msg.key.remoteJid;
    const texto = msg.message.conversation || msg.message.extendedTextMessage?.text || '';
    const t = texto.toLowerCase().trim();

    if (t === 'catalogo' || t === 'catálogo') {
      const productos = await getProductos();
      await sock.sendMessage(from, { text: 'Con gusto le comparto nuestro catálogo de llaveros:' });
      for (let p of productos) {
        await sock.sendMessage(from, { image: { url: p.foto }, caption: `*${p.nombre}*\nPrecio: $${p.precio}\n${p.descripcion}\nStock: ${p.stock}\n\nPara pedir escriba: quiero ${p.nombre}` });
      }
      return;
    }

    if (t.startsWith('quiero')) {
      await guardarCliente(from);
      await guardarPedido(from, texto, texto);
      await sock.sendMessage(from, { text: `Excelente elección. Ya registré su pedido de ${texto}. ¿Me podría compartir su nombre y ciudad para continuar, por favor?` });
      return;
    }

    const respuesta = await preguntarIA(texto);
    await sock.sendMessage(from, { text: respuesta });
  });
}
startBot();
