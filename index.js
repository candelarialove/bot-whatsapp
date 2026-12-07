const express = require('express');
const axios = require('axios');
const { createClient } = require('@supabase/supabase-js');
const OpenAI = require('openai');

const app = express();
app.use(express.json());

// ===================== CONFIG =====================
const PORT = process.env.PORT || 3000;
const WHATSAPP_TOKEN = process.env.WHATSAPP_TOKEN;
const PHONE_NUMBER_ID = process.env.PHONE_NUMBER_ID;
const VERIFY_TOKEN = process.env.VERIFY_TOKEN;
const GRAPH_API_URL = `https://graph.facebook.com/v21.0/${PHONE_NUMBER_ID}/messages`;

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

const openrouter = new OpenAI({
  baseURL: 'https://openrouter.ai/api/v1',
  apiKey: process.env.OPENROUTER_API_KEY,
});

const NEGOCIO = {
  nombre: 'Artesanal MX',
  horario: 'Lunes a sábado de 9:00 a 19:00',
  envio: 'Hacemos envíos a todo México. Envío gratis en compras arriba de $800.',
  pago: 'Aceptamos transferencia, OXXO, tarjeta y pago contra entrega.',
  mayoreo: 'Sí manejamos mayoreo desde 10 piezas; te paso precio por mensaje.',
  ubicacion: 'Estamos en CDMX, pero enviamos a todo el país.',
  garantia: 'Todas nuestras piezas tienen garantía por defecto de fábrica.'
};

// ===================== UTILIDADES =====================
function formatearPrecio(n) {
  const num = Number(n) || 0;
  return '$' + num.toLocaleString('es-MX', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
}
function elegirAlAzar(arr) { return arr[Math.floor(Math.random() * arr.length)]; }

// ===================== HUMOR MEXICANO =====================
const RESPUESTAS_CHISTOSAS = {
  organos: [
    'Jajaja, riñón no, pero tengo cosas que te van a enamorar más que un trasplante 😅 ¿Te muestro el catálogo?',
    'No manejamos órganos, pero sí piezas hechas a mano con todo el cariño 🫶 ¿Qué andas buscando?',
    'Riñón no, joven 😂 pero si buscas algo que te dure, aquí tenemos. ¿Te paso el catálogo?',
    '¡Ay! Ese no lo tengo en stock 😅 Pero dime qué sí necesitas y te ayudo.'
  ],
  regateo: [
    'Jajaja ojalá, pero si te lo regalo mi jefa me corre 😅 Te puedo dar el mejor precio, ¿va?',
    'Gratis no, pero te prometo que vale cada peso 🫶 ¿Qué te interesa?',
    '¡No manches! 😂 A ese precio ni yo como. Pero checa, tengo opciones para todos los presupuestos.',
    'Te lo dejo en el mejor precio que puedo, ¿eh? Pero regalado sí está difícil 😂'
  ],
  coqueteo: [
    'Jajaja, ando comprometida con el trabajo 😅 Pero contigo sí hago excepción... para venderte algo bonito 🫶',
    'Ay, qué lindo, pero aquí solo ando de vendedora 😂 ¿Te muestro algo?',
    'Me sonrojas 🫣 pero mejor te conquisto con productos hechos a mano, ¿va?'
  ],
  soyBot: [
    'Soy Sofía, la de la tienda 😊 ¿En qué te ayudo?',
    'Humana, humana... bueno, casi 😅 Pero te atiendo como se debe. ¿Qué buscas?',
    '¿Bot? No, soy Sofía, la de la tienda 🫶 Pregúntame lo que quieras.'
  ],
  fueraDeTema: [
    'Jajaja, esa sí me agarra fuera de mi zona 😅 Yo solo ando por aquí para atención al cliente de ' + NEGOCIO.nombre + '. ¿Te ayudo con un producto?',
    'Uy, para eso no me alcanza el sueldo 😂 Pero de productos hechos a mano, soy experta. ¿Qué buscas?',
    'Jajaja, esa pregunta está mejor para Google 😅 Aquí ando para lo de la tienda. ¿Te muestro algo?'
  ]
};

const DISPARADORES_HUMOR = [
  { tipo: 'organos', regex: /(ri[ñn][oó]n|h[ií]gado|[oó]rgano|trasplante|sangre|m[eé]dula)/i },
  { tipo: 'regateo', regex: /(regalas|gratis|de a gratis|regalado|barato|descuentazo|me lo das|sin costo|de gorra)/i },
  { tipo: 'coqueteo', regex: /(novi[ao]|solter[ao]|est[aá]s soltera|tu n[uú]mero|me pasas tu|salimos|guapa|hermosa|preciosa|te ves bien|me gustas|cita|amor)/i },
  { tipo: 'soyBot', regex: /(eres (un )?bot|eres (una )?(ia|inteligencia artificial|m[aá]quina)|eres humana|eres real|eres persona)/i },
  { tipo: 'fueraDeTema', regex: /(receta|c[oó]mo se hace|chiste|pol[ií]tica|presidente|f[uú]tbol|clima|noticias|hor[oó]scopo)/i }
];

function respuestaChistosa(texto) {
  for (const d of DISPARADORES_HUMOR) {
    if (d.regex.test(texto)) {
      const opciones = RESPUESTAS_CHISTOSAS[d.tipo] || [];
      if (opciones.length === 0) continue;
      return elegirAlAzar(opciones);
    }
  }
  return null;
}

// ===================== PRODUCTOS Y BD =====================
async function obtenerProductos() {
  const { data } = await supabase.from('productos').select('*').eq('activo', true).order('nombre');
  return data || [];
}

function extraerItemsDelTexto(texto, productos) {
  const items = [];
  const lower = texto.toLowerCase();
  productos.forEach(function (p) {
    const nombreLower = p.nombre.toLowerCase();
    const palabras = nombreLower.split(/\s+/).filter(function (w) { return w.length > 3; });
    const menciona = lower.includes(nombreLower) || (palabras.length > 0 && palabras.every(function (w) { return lower.includes(w); }));
    if (!menciona) return;
    let cantidad = 1;
    const idx = lower.indexOf(palabras[0] || nombreLower);
    const antes = lower.slice(Math.max(0, idx - 15), idx);
    const despues = lower.slice(idx + nombreLower.length, idx + nombreLower.length + 15);
    const numAntes = antes.match(/(\d+)\s*$/);
    const numDespues = despues.match(/^\s*(?:x|por|piezas?|pzas?)?\s*(\d+)/);
    if (numAntes) cantidad = parseInt(numAntes[1], 10);
    else if (numDespues) cantidad = parseInt(numDespues[1], 10);
    if (cantidad < 1 || cantidad > 100) cantidad = 1;
    items.push({ producto: p, cantidad: cantidad });
  });
  return items;
}

// ===================== WEBHOOK (META) =====================
app.get('/webhook', (req, res) => {
  const mode = req.query['hub.mode'];
  const token = req.query['hub.verify_token'];
  const challenge = req.query['hub.challenge'];

  if (mode === 'subscribe' && token === VERIFY_TOKEN) {
    console.log('✅ Webhook verificado por Meta');
    res.status(200).send(challenge);
  } else {
    res.sendStatus(403);
  }
});

app.post('/webhook', async (req, res) => {
  const body = req.body;

  // Respondemos 200 inmediatamente a Meta para que no reintente
  res.status(200).send('EVENT_RECEIVED');

  if (body.object === 'whatsapp_business_account') {
    try {
      const entry = body.entry?.[0];
      const changes = entry?.changes?.[0];
      const value = changes?.value;
      const message = value?.messages?.[0];

      if (message && message.type === 'text') {
        const from = message.from;
        const texto = message.text.body;
        const nombre = value.contacts?.[0]?.profile?.name || 'Cliente';
        
        console.log(`📩 Mensaje de ${nombre} (${from}): ${texto}`);
        
        // Procesar el mensaje (no bloqueante)
        procesarMensaje(from, nombre, texto).catch(console.error);
      }
    } catch (error) {
      console.error('Error procesando webhook:', error);
    }
  }
});

// ===================== LÓGICA DEL BOT =====================
async function procesarMensaje(from, nombre, texto) {
  const lower = texto.toLowerCase().trim();
  const productos = await obtenerProductos();
  
  let respuesta = null;

  // 1. Saludo simple
  if (/^(hola|holi|buenas|buen d[ií]a|buenas tardes|buenas noches|qu[eé] tal|hey|saludos)[\s.!¡?]*$/i.test(texto)) {
    respuesta = `¡Hola ${nombre}! 👋 Soy Sofía de ${NEGOCIO.nombre}. ¿Qué andas buscando hoy?`;
  } 
  
  // 2. Catálogo
  else if (/(im[aá]genes|im[aá]gen|fotos?|catalogo|catálogo)/i.test(texto)) {
    if (productos.length === 0) {
      respuesta = 'Ahorita no tengo productos en catálogo.';
    } else {
      let txt = '📦 *Nuestro catálogo:*\n\n';
      productos.forEach((p, i) => {
        txt += `${i + 1}. *${p.nombre}* - ${formatearPrecio(p.precio)}\n${p.stock > 0 ? 'Disponible' : 'Agotado'}\n\n`;
      });
      txt += '¿Te interesa alguno?';
      respuesta = txt;
    }
  }

  // 3. Precios y Sumas
  else if (/(precio|cu[aá]nto (cuesta|vale|sale|est[aá])|a c[oó]mo|cu[aá]nto es|total|suma|cu[aá]nto ser[ií]a)/i.test(texto)) {
    const items = extraerItemsDelTexto(texto, productos);
    if (items.length > 0) {
      let total = 0;
      const lineas = items.map(it => {
        const subtotal = Number(it.producto.precio) * it.cantidad;
        total += subtotal;
        return `• ${it.cantidad} x *${it.producto.nombre}* = ${formatearPrecio(subtotal)}`;
      });
      respuesta = `Te queda así:\n\n${lineas.join('\n')}\n\n*Total: ${formatearPrecio(total)}*`;
      if (total >= 800) respuesta += '\n🎉 ¡Tienes envío gratis!';
    } else if (productos.length > 0) {
      const nombres = productos.slice(0, 5).map(p => `• *${p.nombre}* - ${formatearPrecio(p.precio)}`).join('\n');
      respuesta = `Estos son los precios que manejamos:\n\n${nombres}\n\n¿Cuál te interesa?`;
    }
  }

  // 4. Envíos / Pagos
  else if (/(env[ií]o|env[ií]an|domicilio|pago|pagar|transferencia|oxxo|tarjeta)/i.test(texto)) {
    respuesta = `${NEGOCIO.envio}\n\n${NEGOCIO.pago}`;
  }

  // 5. Humor / Fuera de tema
  if (!respuesta) {
    const chistosa = respuestaChistosa(texto);
    if (chistosa) respuesta = chistosa;
  }

  // 6. Fallback a IA (OpenRouter)
  if (!respuesta) {
    try {
      const listaProductos = productos.map(p => `- ${p.nombre}: ${formatearPrecio(p.precio)} (${p.stock} disp.)`).join('\n');
      
      const completion = await openrouter.chat.completions.create({
        model: 'openrouter/free',
        messages: [
          { role: 'system', content: `Eres "Sofía", vendedora de ${NEGOCIO.nombre}. Responde corto (máx 3 líneas) y amable. Productos reales:\n${listaProductos}\n\nDatos: ${NEGOCIO.envio} ${NEGOCIO.pago} Horario: ${NEGOCIO.horario}. Si no sabes algo, di que lo checas.` },
          { role: 'user', content: texto }
        ],
      });
      respuesta = completion.choices[0].message.content.trim();
    } catch (err) {
      console.error('Error IA OpenRouter:', err.message);
      respuesta = 'En un momento te atiendo, estoy revisando tu consulta 🙏';
    }
  }

  // Enviar la respuesta final
  await enviarMensajeWhatsApp(from, respuesta);
}

// ===================== ENVIAR MENSAJE (API META) =====================
async function enviarMensajeWhatsApp(to, texto) {
  try {
    await axios.post(
      GRAPH_API_URL,
      {
        messaging_product: 'whatsapp',
        to: to,
        type: 'text',
        text: { body: texto },
      },
      {
        headers: {
          Authorization: `Bearer ${WHATSAPP_TOKEN}`,
          'Content-Type': 'application/json',
        },
      }
    );
    console.log(`✅ Mensaje enviado a ${to}`);
  } catch (error) {
    console.error('❌ Error enviando mensaje:', error.response?.data || error.message);
  }
}

// ===================== SERVIDOR =====================
app.get('/', (req, res) => res.send('Bot API Oficial activo ✅'));
app.listen(PORT, () => console.log(`🚀 Servidor en puerto ${PORT}`));
