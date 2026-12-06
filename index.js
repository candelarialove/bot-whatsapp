const WebSocket = require('ws');
global.WebSocket = WebSocket;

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
const supabase = createClient(process.env.SUPABASE_URL, supabaseKey, {
  auth: { persistSession: false, autoRefreshToken: false },
  realtime: { params: { eventsPerSecond: 1 } }
});

function limpiarNumero(jid = '') {
  return jid.replace(/@(s\.whatsapp\.net|lid)$/, '');
}

async function obtenerProductos() {
  const { data, error } = await supabase
    .from('productos')
    .select('id, nombre, precio, descripcion, foto, stock')
    .order('nombre');

  if (error) {
    console.log('Error productos:', error.message);
    return [];
  }
  return data || [];
}

async function guardarClienteYPedido(datosEncuesta) {
  const {
    telefono,
    nombre,
    ciudad,
    producto,
    color,
    tipo_entrega,
    fecha_entrega,
    mensaje
  } = datosEncuesta;

  const { error: errCliente } = await supabase
    .from('clientes')
    .upsert(
      {
        telefono,
        nombre,
        ciudad
      },
      { onConflict: 'telefono' }
    );

  if (errCliente) {
    throw new Error(`Error guardando en clientes: ${errCliente.message}`);
  }

  const { data: pedidoCreado, error: errPedido } = await supabase
    .from('pedidos')
    .insert({
      telefono,
      producto,
      color,
      tipo_entrega,
      fecha_entrega,
      mensaje
    })
    .select('id, created_at')
    .single();

  if (errPedido) {
    throw new Error(`Error guardando en pedidos: ${errPedido.message}`);
  }

  // Descontar 1 unidad de stock si coincide con un producto en catálogo y tiene stock disponible
  const { data: prodMatch } = await supabase
    .from('productos')
    .select('id, nombre, stock')
    .ilike('nombre', producto.trim())
    .maybeSingle();

  if (prodMatch && typeof prodMatch.stock === 'number' && prodMatch.stock > 0) {
    const { error: errStock } = await supabase
      .from('productos')
      .update({ stock: prodMatch.stock - 1 })
      .eq('id', prodMatch.id);

    if (errStock) {
      console.log('Error actualizando stock:', errStock.message);
    }
  }

  return pedidoCreado;
}

async function guardarMensaje(numero, nombre, pregunta, respuesta) {
  try {
    await supabase
      .from('clientes')
      .upsert(
        {
          telefono: numero,
          nombre: nombre || 'Sin nombre'
        },
        { onConflict: 'telefono', ignoreDuplicates: false }
      );

    const { error } = await supabase.from('mensajes').insert({
      numero,
      mensaje_usuario: pregunta,
      respuesta_bot: respuesta
    });

    if (error) {
      console.log('Nota al guardar mensaje (verifica tabla mensajes):', error.message);
    } else {
      console.log(`Guardado: ${numero} -> ${pregunta}`);
    }
  } catch (e) {
    console.log('Error Supabase:', e.message);
  }
}
// ===================================

// === SERVIDOR WEB ===
const app = express();
app.get('/', (req, res) => res.send('Bot WhatsApp + Gemini + Supabase + Encuesta activo ✅'));

app.get('/datos', async (req, res) => {
  if (process.env.ADMIN_TOKEN && req.query.token !== process.env.ADMIN_TOKEN) {
    return res.status(401).json({ error: 'No autorizado' });
  }

  const [clientesRes, pedidosRes, productosRes] = await Promise.all([
    supabase.from('clientes').select('*').limit(50),
    supabase.from('pedidos').select('*').order('created_at', { ascending: false }).limit(50),
    supabase.from('productos').select('*').order('nombre')
  ]);

  res.json({
    clientes: clientesRes.data || [],
    pedidos: pedidosRes.data || [],
    productos: productosRes.data || []
  });
});

app.get('/productos', async (req, res) => {
  const productos = await obtenerProductos();
  res.json(productos);
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log('Servidor web activo en puerto ' + PORT));
// ====================

const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);
const model = genAI.getGenerativeModel({
  model: 'gemini-3.8-flash',
  systemInstruction:
    'Eres un vendedor amigable de WhatsApp. Responde corto, útil y en español.'
});

const mensajesProcesados = new Set();
const encuestasActivas = new Map();
let isStarting = false;
let reconnectTimer = null;

function esperar(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function esErrorTemporal(err) {
  const msgError = String(err?.message || '');
  return msgError.includes('503') || msgError.includes('429');
}

// Reintentos rápidos en segundos (2s, 4s, 8s)
async function generarConReintentosSegundos(prompt, delaysSegundosMs = [2000, 4000, 8000]) {
  let ultimoError;
  const totalIntentos = delaysSegundosMs.length + 1;

  for (let i = 0; i < totalIntentos; i++) {
    try {
      return await model.generateContent(prompt);
    } catch (err) {
      ultimoError = err;
      if (!esErrorTemporal(err) || i === totalIntentos - 1) {
        throw err;
      }
      const esperaMs = delaysSegundosMs[i];
      console.log(
        `Gemini ocupado (intento en segundos ${i + 1}/${delaysSegundosMs.length}), reintentando en ${esperaMs / 1000}s...`
      );
      await esperar(esperaMs);
    }
  }
  throw ultimoError;
}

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
    console.log('Error borrando auth:', e.message);
  }
}

async function manejarEncuesta(sock, jid, numero, nombrePush, texto) {
  const estado = encuestasActivas.get(numero);
  const lower = texto.toLowerCase();

  if (lower === 'cancelar' || lower === '/cancelar') {
    encuestasActivas.delete(numero);
    await sock.sendMessage(jid, { text: 'Encuesta cancelada. ¿En qué más te puedo ayudar?' });
    return true;
  }

  const iniciaEncuesta =
    lower === '/encuesta' ||
    lower === 'encuesta' ||
    lower === 'pedido' ||
    lower.includes('realizar pedido') ||
    lower.includes('hacer pedido');

  if (!estado && iniciaEncuesta) {
    encuestasActivas.set(numero, {
      paso: 'nombre',
      datos: {
        telefono: numero,
        nombre: nombrePush !== 'Sin nombre' ? nombrePush : '',
        ciudad: '',
        producto: '',
        color: '',
        tipo_entrega: '',
        fecha_entrega: '',
        mensaje: ''
      }
    });

    await sock.sendMessage(jid, {
      text: '¡Perfecto! Vamos a registrar tus datos y tu pedido.\n\n*Paso 1/6:* ¿Cuál es tu *nombre completo*? (Escribe *cancelar* para salir)'
    });
    return true;
  }

  if (!estado) return false;

  const d = estado.datos;

  switch (estado.paso) {
    case 'nombre':
      d.nombre = texto;
      estado.paso = 'ciudad';
      await sock.sendMessage(jid, { text: '*Paso 2/6:* ¿De qué *ciudad* nos escribes?' });
      return true;

    case 'ciudad':
      d.ciudad = texto;
      estado.paso = 'producto';
      await sock.sendMessage(jid, { text: '*Paso 3/6:* ¿Qué *producto* te gustaría pedir?' });
      return true;

    case 'producto':
      d.producto = texto;
      estado.paso = 'color';
      await sock.sendMessage(jid, { text: '*Paso 4/6:* ¿De qué *color* o diseño lo prefieres?' });
      return true;

    case 'color':
      d.color = texto;
      estado.paso = 'tipo_entrega';
      await sock.sendMessage(jid, {
        text: '*Paso 5/6:* ¿Qué *tipo de entrega* prefieres? (Ej. Envío a domicilio, Punto de entrega, Recoger)'
      });
      return true;

    case 'tipo_entrega':
      d.tipo_entrega = texto;
      estado.paso = 'fecha_entrega';
      await sock.sendMessage(jid, {
        text: '*Paso 6/6:* ¿Para qué *fecha de entrega* lo necesitas?'
      });
      return true;

    case 'fecha_entrega':
      d.fecha_entrega = texto;
      estado.paso = 'mensaje';
      await sock.sendMessage(jid, {
        text: '¡Último detalle! Escribe un *mensaje o nota adicional* (o escribe *ninguno*):'
      });
      return true;

    case 'mensaje':
      d.mensaje = lower === 'ninguno' ? '' : texto;
      encuestasActivas.delete(numero);

      try {
        const pedidoGuardado = await guardarClienteYPedido(d);
        const folio = pedidoGuardado?.id ? `#${pedidoGuardado.id}` : 'registrado';

        await sock.sendMessage(jid, {
          text:
            `✅ *¡Pedido ${folio} guardado con éxito!*\n\n` +
            `*Nombre:* ${d.nombre}\n` +
            `*Ciudad:* ${d.ciudad}\n` +
            `*Producto:* ${d.producto}\n` +
            `*Color:* ${d.color}\n` +
            `*Entrega:* ${d.tipo_entrega}\n` +
            `*Fecha entrega:* ${d.fecha_entrega}\n` +
            `*Mensaje:* ${d.mensaje || 'Sin nota'}\n\n` +
            `En breve revisaremos tu solicitud. Si quieres hacer otro, escribe *realizar pedido* o consulta tus pedidos con */mispedidos*.`
        });

        if (process.env.ADMIN_PHONE) {
          const adminJid = `${process.env.ADMIN_PHONE.replace(/\D/g, '')}@s.whatsapp.net`;
          await sock.sendMessage(adminJid, {
            text:
              `🔔 *Nuevo pedido ${folio}*\n` +
              `Cliente: ${d.nombre} (${d.telefono})\n` +
              `Ciudad: ${d.ciudad}\n` +
              `Producto: ${d.producto} | Color: ${d.color}\n` +
              `Entrega: ${d.tipo_entrega} | Fecha: ${d.fecha_entrega}\n` +
              `Nota: ${d.mensaje || 'Sin nota'}`
          });
        }
      } catch (err) {
        console.error('Error al guardar encuesta:', err.message);
        await sock.sendMessage(jid, {
          text: 'Hubo un problema guardando tus datos en la base de datos. Intenta escribir *realizar pedido* de nuevo.'
        });
      }
      return true;
  }

  return false;
}

async function start() {
  if (isStarting) return;
  isStarting = true;

  try {
    const { version } = await fetchLatestBaileysVersion();
    const { state, saveCreds } = await useMultiFileAuthState('auth');
    const sock = makeWASocket({
      version,
      auth: state,
      logger: pino({ level: 'silent' }),
      printQRInTerminal: false,
      browser: ['Bot Gemini', 'Chrome', '1.0'],
      syncFullHistory: false
    });

    // Reintentos escalonados en minutos (1m, 3m, 6m)
    const INTERVALOS_MINUTOS_MS = [
      1 * 60 * 1000,
      3 * 60 * 1000,
      6 * 60 * 1000
    ];

    function programarReintentosMinutos({ jid, numero, nombre, texto, promptBase }) {
      let resuelto = false;

      INTERVALOS_MINUTOS_MS.forEach((delayMs, idx) => {
        const minutos = delayMs / 60000;
        const esUltimo = idx === INTERVALOS_MINUTOS_MS.length - 1;

        setTimeout(async () => {
          if (resuelto) return;

          try {
            await sock.sendPresenceUpdate('composing', jid);
            const result = await generarConReintentosSegundos(promptBase, [5000]);
            const respuesta = result.response.text()?.trim();
            await sock.sendPresenceUpdate('paused', jid);

            if (!respuesta || resuelto) return;
            resuelto = true;

            await guardarMensaje(numero, nombre, texto, respuesta);
            await sock.sendMessage(jid, {
              text: `*(Respuesta tras reintento de ${minutos} min)*\n\n${respuesta}`
            });
          } catch (err) {
            console.error(`Falló reintento de ${minutos}m:`, err.message);
            try {
              await sock.sendPresenceUpdate('paused', jid);
            } catch (_) {}

            if (esUltimo && !resuelto) {
              try {
                await sock.sendMessage(jid, {
                  text: 'Reintenté en segundos y a los 1, 3 y 6 minutos, pero Gemini sigue saturado. Intenta de nuevo más tarde.'
                });
              } catch (_) {}
            }
          }
        }, delayMs);
      });
    }

    sock.ev.on('creds.update', saveCreds);

    sock.ev.on('connection.update', (update) => {
      const { connection, lastDisconnect, qr } = update;
      if (qr) {
        console.log('=== ESCANEA ESTE QR ===');
        qrcode.generate(qr, { small: true });
      }
      if (connection === 'close') {
        isStarting = false;
        const code = lastDisconnect?.error?.output?.statusCode;
        console.log('Desconectado, codigo:', code);
        if (code === 405 || code === 401) {
          clearAuth();
          scheduleReconnect(3000);
        } else if (code !== DisconnectReason.loggedOut) {
          scheduleReconnect(3000);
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

      const msgId = msg.key?.id;
      if (msgId) {
        if (mensajesProcesados.has(msgId)) return;
        mensajesProcesados.add(msgId);
        setTimeout(() => mensajesProcesados.delete(msgId), 60000);
      }

      const numero = limpiarNumero(jid);
      const nombre = (msg.pushName || 'Sin nombre').trim() || 'Sin nombre';
      console.log(`Mensaje de ${nombre} (${numero}):`, texto);

      // Flujo de encuesta / registro de pedido
      const loManejoEncuesta = await manejarEncuesta(sock, jid, numero, nombre, texto);
      if (loManejoEncuesta) return;

      const lower = texto.toLowerCase();

      // COMANDO: /mispedidos
      if (lower === '/mispedidos' || lower === 'mis pedidos') {
        const { data: pedidosCliente, error } = await supabase
          .from('pedidos')
          .select('id, producto, color, tipo_entrega, fecha_entrega, mensaje, created_at')
          .eq('telefono', numero)
          .order('created_at', { ascending: false })
          .limit(5);

        if (error) {
          await sock.sendMessage(jid, { text: 'No pude consultar tus pedidos en este momento.' });
          return;
        }

        if (!pedidosCliente || pedidosCliente.length === 0) {
          await sock.sendMessage(jid, {
            text: 'Aún no tienes pedidos registrados. Escribe *realizar pedido* para hacer uno.'
          });
          return;
        }

        let txt = '📋 *Tus últimos pedidos:*\n\n';
        pedidosCliente.forEach((p) => {
          txt +=
            `Folio #${p.id}: *${p.producto}* (${p.color || 'sin color'})\n` +
            `Entrega: ${p.tipo_entrega || '-'} | Fecha: ${p.fecha_entrega || '-'}\n` +
            `Nota: ${p.mensaje || 'Sin nota'}\n---\n`;
        });
        await sock.sendMessage(jid, { text: txt });
        return;
      }

      // COMANDO: /productos o /catalogo
      if (lower === '/productos' || lower === '/catalogo' || lower === 'catalogo') {
        const productos = await obtenerProductos();
        if (productos.length === 0) {
          await sock.sendMessage(jid, { text: 'Aún no tengo productos en catálogo.' });
          return;
        }
        let txt = '📦 *Nuestro Catálogo:*\n\n';
        productos.forEach((p) => {
          txt += `*${p.nombre}* - $${p.precio}\n${p.descripcion || ''}\nStock: ${p.stock}\n---\n`;
        });
        await sock.sendMessage(jid, { text: txt });
        await guardarMensaje(numero, nombre, texto, txt);
        return;
      }

      if (lower === '/historial') {
        const { data } = await supabase
          .from('mensajes')
          .select('*')
          .eq('numero', numero)
          .order('fecha', { ascending: false })
          .limit(5);

        let txt = 'Tu historial:\n\n';
        if (data && data.length > 0) {
          data.reverse().forEach((h) => {
            txt += `Tu: ${h.mensaje_usuario}\nBot: ${h.respuesta_bot}\n---\n`;
          });
        } else {
          txt = 'Aún no tienes mensajes en tu historial.';
        }
        await sock.sendMessage(jid, { text: txt });
        return;
      }

      const productos = await obtenerProductos();
      const listaProductos = productos
        .map((p) => `- ${p.nombre}: $${p.precio}, stock ${p.stock}, ${p.descripcion || ''}`)
        .join('\n');

      const prompt =
        `ESTOS SON TUS PRODUCTOS REALES DE LA BASE DE DATOS, SOLO VENDE ESTOS, NO INVENTES OTROS:\n` +
        `${listaProductos || 'No hay productos disponibles'}\n\n` +
        `Si te preguntan precio o stock, usa EXACTAMENTE los datos de arriba.\n` +
        `Si te preguntan por un producto que NO está en la lista, di que no lo tienes y ofrece uno similar de la lista.\n` +
        `Si te piden catálogo, muestra la lista.\n` +
        `Si quieren hacer un pedido o encuesta, indícales que pueden escribir *realizar pedido*.\n` +
        `Mensaje del cliente: ${texto}`;

      try {
        await sock.sendPresenceUpdate('composing', jid);
        const result = await generarConReintentosSegundos(prompt, [2000, 4000, 8000]);
        const respuesta = result.response.text()?.trim();
        await sock.sendPresenceUpdate('paused', jid);

        if (!respuesta) return;

        await guardarMensaje(numero, nombre, texto, respuesta);
        await sock.sendMessage(jid, { text: respuesta });
      } catch (e) {
        console.log('Error Gemini:', e.message);
        try {
          await sock.sendPresenceUpdate('paused', jid);
          if (esErrorTemporal(e)) {
            await sock.sendMessage(jid, {
              text: 'Gemini está saturado ahorita. Ya reintenté en segundos y seguiré intentando en 1, 3 y 6 minutos; te envío la respuesta aquí mismo.'
            });
            programarReintentosMinutos({ jid, numero, nombre, texto, promptBase: prompt });
          } else {
            await sock.sendMessage(jid, {
              text: 'Perdón, ando fallando tantito, intenta de nuevo.'
            });
          }
        } catch (_) {}
      }
    });
  } catch (err) {
    isStarting = false;
    console.log('Error en start():', err.message);
    scheduleReconnect(5000);
  }
}

start();
