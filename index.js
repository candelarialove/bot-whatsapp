const express = require('express');
const axios = require('axios');
const { createClient } = require('@supabase/supabase-js');
const OpenAI = require('openai');
const nodemailer = require('nodemailer');

const app = express();
app.use(express.json());

// ===================== CONFIG =====================
const PORT = process.env.PORT || 3000;
const WHATSAPP_TOKEN = process.env.WHATSAPP_TOKEN;
const PHONE_NUMBER_ID = process.env.PHONE_NUMBER_ID;
const VERIFY_TOKEN = process.env.VERIFY_TOKEN;
const GRAPH_API_URL = `https://graph.facebook.com/v21.0/${PHONE_NUMBER_ID}/messages`;

const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_KEY;
const supabase = createClient(process.env.SUPABASE_URL, supabaseKey);

const openrouter = new OpenAI({
  baseURL: 'https://openrouter.ai/api/v1',
  apiKey: process.env.OPENROUTER_API_KEY || 'dummy_key',
});

const transporter = nodemailer.createTransport({
  service: 'gmail',
  auth: {
    user: process.env.EMAIL_USER,
    pass: process.env.EMAIL_PASS,
  },
});

const NEGOCIO = {
  nombre: 'Luni Crochet',
  creador: 'Carlos M.',
  proposito: 'un emprendimiento lleno de amor hecho por su hija',
  email_atencion: 'luni.crochetow@gmail.com',
  horario: 'Lunes a sábado de 9:00 a 19:00',
  envio: 'Hacemos envíos a todo México. Envío gratis en compras arriba de $800.',
  pago: 'Aceptamos transferencia, OXXO, tarjeta y pago contra entrega.',
  mayoreo: 'Sí manejamos mayoreo desde 10 piezas; te paso precio por mensaje.',
  ubicacion: 'Estamos en CDMX, pero enviamos a todo el país.',
  garantia: 'Todas nuestras piezas tienen garantía por defecto de fábrica.'
};

// ===================== UTILIDADES =====================
function formatearPrecio(n) { return '$' + (Number(n) || 0).toLocaleString('es-MX'); }
function elegirAlAzar(arr) { return arr[Math.floor(Math.random() * arr.length)]; }

// Limpia el texto para tolerar faltas de ortografía (quita acentos y signos)
function limpiarTextoParaBusqueda(t) {
  return t.toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[.,\/#!$%\^&\*;:{}=\-_`~()]/g, " ")
    .trim();
}

// ===================== HUMOR Y RESPUESTAS =====================
const RESPUESTAS_CHISTOSAS = {
  organos: ['Jajaja, riñón no 😅 ¿Te muestro el catálogo?', 'No manejamos órganos 🫶 ¿Qué buscas?'],
  regateo: ['Jajaja ojalá, pero si te lo regalo mi jefa me corre 😅 Te doy buen precio, ¿va?', 'Gratis no 🫶 ¿Qué te interesa?'],
  coqueteo: ['Ando comprometida con el trabajo 😅 ¿Te muestro algo?', 'Me sonrojas 🫣 mejor te conquisto con productos hechos a mano.'],
  soyBot: ['Soy Sofía, la asistente de Luni Crochet 😊 ¿En qué te ayudo?', 'Humana, casi 😅 Pero te atiendo bien. ¿Qué buscas?'],
  fueraDeTema: ['Jajaja, esa sí me agarra fuera de mi zona 😅 Solo hago atención al cliente. ¿Te ayudo con algo?', 'Uy, para eso no me alcanza el sueldo 😂 ¿Buscas algún producto?']
};
const DISPARADORES_HUMOR = [
  { tipo: 'organos', regex: /(riñon|higado|organo|trasplante|sangre|medula)/i },
  { tipo: 'regateo', regex: /(regalas|gratis|de a gratis|regalado|barato|descuentazo|me lo das|sin costo|de gorra)/i },
  { tipo: 'coqueteo', regex: /(novio|novia|soltero|soltera|estas soltera|tu numero|me pasas tu|salimos|guapa|hermosa|preciosa|te ves bien|me gustas|cita|amor)/i },
  { tipo: 'soyBot', regex: /(eres (un )?bot|eres (una )?(ia|inteligencia artificial|maquina)|eres humana|eres real|eres persona)/i },
  { tipo: 'fueraDeTema', regex: /(receta|como se hace|chiste|politica|presidente|futbol|clima|noticias|horoscopo)/i }
];
function respuestaChistosa(texto) {
  const limpio = limpiarTextoParaBusqueda(texto);
  for (const d of DISPARADORES_HUMOR) {
    if (d.regex.test(limpio)) return elegirAlAzar(RESPUESTAS_CHISTOSAS[d.tipo] || []);
  }
  return null;
}

// ===================== BASE DE DATOS (SUPABASE) =====================
let cacheProductos = null;
let ultimoCache = 0;
async function obtenerProductos() {
  if (cacheProductos && Date.now() - ultimoCache < 60000) return cacheProductos;
  const { data, error } = await supabase.from('productos').select('id, nombre, precio, descripcion, foto, stock').eq('activo', true).order('nombre');
  if (error) return cacheProductos || [];
  cacheProductos = data || [];
  ultimoCache = Date.now();
  return cacheProductos;
}

async function guardarMensaje(numero, nombre, pregunta, respuesta) {
  try {
    await supabase.from('clientes').upsert({ telefono: numero, nombre: nombre || 'Sin nombre' }, { onConflict: 'telefono', ignoreDuplicates: true });
    await supabase.from('mensajes').insert({ numero, mensaje_usuario: pregunta, respuesta_bot: respuesta });
  } catch (e) { console.log('Error BD:', e.message); }
}

async function cargarEncuesta(numero) {
  const { data } = await supabase.from('encuestas').select('*').eq('telefono', numero).maybeSingle();
  return data || null;
}
async function guardarEstadoEncuesta(numero, paso, datos) {
  await supabase.from('encuestas').upsert({ telefono: numero, paso, datos, updated_at: new Date().toISOString() }, { onConflict: 'telefono' });
}
async function borrarEncuesta(numero) { await supabase.from('encuestas').delete().eq('telefono', numero); }

async function guardarClienteYPedido(d) {
  await supabase.from('clientes').upsert({ telefono: d.telefono, nombre: d.nombre, ciudad: d.ciudad }, { onConflict: 'telefono' });
  const { data: pedido, error } = await supabase.from('pedidos').insert({ 
    telefono: d.telefono, 
    producto: d.producto, 
    color: d.color, 
    tipo_entrega: d.tipo_entrega, 
    fecha_entrega: d.fecha_entrega, 
    mensaje: d.mensaje 
  }).select('id').single();
  if (error) throw error;
  await supabase.rpc('descontar_stock', { nombre_producto: d.producto.trim() });
  return pedido;
}

// ===================== ENVÍO DE CORREO =====================
async function enviarCorreoConfirmacion(d, pedidoId, total) {
  try {
    const mailOptions = {
      from: process.env.EMAIL_USER,
      to: NEGOCIO.email_atencion,
      subject: `Se envía confirmación de pedido #${pedidoId} - ${d.producto}`,
      html: `
        <h2>¡Nuevo Pedido Registrado en Luni Crochet!</h2>
        <p><strong>Folio:</strong> #${pedidoId}</p>
        <p><strong>Producto apartado:</strong> ${d.producto}</p>
        <p><strong>Precio:</strong> ${formatearPrecio(total)}</p>
        <hr>
        <h3>Datos del Comprador:</h3>
        <ul>
          <li><strong>Nombre:</strong> ${d.nombre}</li>
          <li><strong>Teléfono:</strong> ${d.telefono}</li>
          <li><strong>Ciudad:</strong> ${d.ciudad}</li>
        </ul>
        <hr>
        <h3>Detalles de Entrega:</h3>
        <ul>
          <li><strong>Tipo de entrega:</strong> ${d.tipo_entrega}</li>
          <li><strong>Fecha solicitada:</strong> ${d.fecha_entrega}</li>
          <li><strong>Nota adicional:</strong> ${d.mensaje || 'Sin nota'}</li>
        </ul>
      `
    };
    await transporter.sendMail(mailOptions);
    console.log(`📧 Correo enviado por el pedido #${pedidoId}`);
  } catch (error) {
    console.error('Error enviando correo:', error.message);
  }
}

// ===================== WEBHOOK (META) =====================
app.get('/webhook', (req, res) => {
  if (req.query['hub.mode'] === 'subscribe' && req.query['hub.verify_token'] === VERIFY_TOKEN) {
    res.status(200).send(req.query['hub.challenge']);
  } else { res.sendStatus(403); }
});

app.post('/webhook', async (req, res) => {
  res.status(200).send('EVENT_RECEIVED');
  try {
    const message = req.body.entry?.[0]?.changes?.[0]?.value?.messages?.[0];
    if (message && message.type === 'text') {
      const from = message.from;
      const texto = message.text.body;
      const nombre = req.body.entry[0].changes[0].value.contacts?.[0]?.profile?.name || 'Cliente';
      await procesarMensaje(from, nombre, texto);
    }
  } catch (e) { console.error('Webhook Error:', e); }
});

// ===================== ENVÍO WHATSAPP =====================
async function enviarMensajeWhatsApp(to, texto) {
  try {
    await axios.post(GRAPH_API_URL, { messaging_product: 'whatsapp', to, type: 'text', text: { body: texto } }, { headers: { Authorization: `Bearer ${WHATSAPP_TOKEN}` } });
  } catch (error) { console.error('Error enviando texto:', error.response?.data || error.message); }
}

async function enviarImagenWhatsApp(to, urlImagen, caption) {
  try {
    await axios.post(GRAPH_API_URL, { 
      messaging_product: 'whatsapp', 
      to, 
      type: 'image', 
      image: { link: urlImagen, caption: caption } 
    }, { headers: { Authorization: `Bearer ${WHATSAPP_TOKEN}` } });
  } catch (error) { console.error('Error enviando imagen:', error.response?.data || error.message); }
}

// ===================== GENERADOR DE DESPEDIDAS EMOTIVAS (IA) =====================
async function generarDespedidaEmotiva(nombreCliente, producto) {
  try {
    const completion = await openrouter.chat.completions.create({
      model: 'openrouter/free',
      messages: [
        { role: 'system', content: 'Eres Sofía, una vendedora mexicana muy cálida y alegre de Luni Crochet. Escribe un mensaje corto (máximo 3 líneas) para despedirte de un cliente que acaba de hacer un pedido. Usa emojis alegres y agradece de corazón que te haya comprado. Sé muy emotiva.' },
        { role: 'user', content: `El cliente se llama ${nombreCliente} y apartó el producto: ${producto}. Escribe ese mensaje de agradecimiento.` }
      ],
    });
    return completion.choices[0].message.content.trim();
  } catch (e) {
    return `¡Mil gracias ${nombreCliente}! 🥳 Me llena de alegría que hayas elegido nuestro trabajo hecho a mano. ¡Tu *${producto}* será preparado con muchísimo cariño! 🫶✨`;
  }
}

// ===================== LÓGICA PRINCIPAL =====================
async function procesarMensaje(numero, nombre, texto) {
  const lower = limpiarTextoParaBusqueda(texto); // Texto limpio para comparar
  let estado = await cargarEncuesta(numero);

  // 1. SI HAY UNA ENCUESTA EN CURSO
  if (estado) {
    if (lower === 'cancelar' || lower === '/cancelar') {
      await borrarEncuesta(numero);
      return enviarMensajeWhatsApp(numero, 'Listo, cancelé el pedido 😊 Cuando quieras escribe *realizar pedido*.');
    }
    
    const d = estado.datos || {};
    const avanzar = async (paso, resp) => {
      await guardarEstadoEncuesta(numero, paso, d);
      await enviarMensajeWhatsApp(numero, resp);
    };

    // --- VALIDACIONES ESTRICTAS PARA EVITAR PEDIDOS FALSOS ---
    switch (estado.paso) {
      case 'nombre': 
        if (texto.length < 3 || /^\d+$/.test(texto)) {
          return enviarMensajeWhatsApp(numero, 'Por favor, escribe tu *nombre real* (mínimo 3 letras) para poder registrarte 😊');
        }
        d.nombre = texto; 
        return avanzar('ciudad', `¡Mucho gusto, ${texto.split(' ')[0]}! ✨ *Paso 2/6:* ¿De qué *ciudad* nos escribes?`);

      case 'ciudad': {
        if (texto.length < 3 || /^\d+$/.test(texto)) {
          return enviarMensajeWhatsApp(numero, 'Escribe el nombre de tu ciudad (mínimo 3 letras), por favor 🏙️');
        }
        d.ciudad = texto;
        const prods = (await obtenerProductos()).filter(p => p.stock > 0);
        d._catalogo = prods.map(p => p.nombre);
        let txt = `¡Perfecto! 🌵 *Paso 3/6:* ¿Qué *producto* quieres? Escribe el *número*:\n\n`;
        prods.forEach((p, i) => { txt += `${i + 1}. ${p.nombre} - ${formatearPrecio(p.precio)}\n`; });
        return avanzar('producto', txt);
      }

      case 'producto': {
        const prods = await obtenerProductos();
        // Tolerancia a errores: busca si el nombre incluye lo que escribió, o si puso el número
        let elegido = prods.find(p => limpiarTextoParaBusqueda(p.nombre).includes(lower)) || prods.find((p, i) => (i + 1) == parseInt(texto));
        
        if (!elegido) {
          return enviarMensajeWhatsApp(numero, 'No encontré ese producto 🤔 Escribe el *número* de la lista (o el nombre exacto) para continuar.');
        }
        d.producto = elegido.nombre;
        d.precio = elegido.precio;
        d.foto = elegido.foto;
        return avanzar('color', `¡Uy, excelente elección! 😍 *${elegido.nombre}* ✅\n\n*Paso 4/6:* ¿De qué *color* o diseño lo prefieres?`);
      }

      case 'color': 
        if (texto.length < 3 || /^\d+$/.test(texto)) {
          return enviarMensajeWhatsApp(numero, 'Dime el color o diseño que te gustaría (ej. "Rojo", "Azul", "Como la foto") 🎨');
        }
        d.color = texto; 
        return avanzar('tipo_entrega', '*Paso 5/6:* ¿Qué *tipo de entrega*? (Domicilio, Recoger, etc.)');

      case 'tipo_entrega': 
        if (texto.length < 3 || /^\d+$/.test(texto)) {
          return enviarMensajeWhatsApp(numero, '¿Cómo prefieres recibirlo? (Envío a domicilio, Recoger en punto, etc.) 🚚');
        }
        d.tipo_entrega = texto; 
        return avanzar('fecha_entrega', '*Paso 6/6:* ¿Para qué *fecha* lo necesitas? (Ej. "Mañana", "15 de Octubre")');

      case 'fecha_entrega': 
        if (texto.length < 3 || /^\d+$/.test(texto)) {
          return enviarMensajeWhatsApp(numero, '¿Para qué fecha o día lo necesitas? 📅');
        }
        d.fecha_entrega = texto; 
        return avanzar('mensaje', '¡Último detalle! Escribe una *nota adicional* (o escribe *ninguno*):');

      case 'mensaje': {
        d.mensaje = lower === 'ninguno' ? '' : texto;
        
        // MENSAJE DE ESPERA ALEGRE
        await enviarMensajeWhatsApp(numero, `¡Perfecto! ✨ Dame un segundito que estoy preparando todo para tu *${d.producto}*... 🧶💖`);
        
        try {
          const pedido = await guardarClienteYPedido({ ...d, telefono: numero });
          await borrarEncuesta(numero);
          
          await enviarCorreoConfirmacion(d, pedido.id, d.precio);

          const resumen = `✅ *¡Pedido #${pedido.id} confirmado!*\n\n*Nombre:* ${d.nombre}\n*Producto:* ${d.producto}\n*Total:* ${formatearPrecio(d.precio)}\n*Entrega:* ${d.tipo_entrega} - ${d.fecha_entrega}\n\n`;
          await enviarMensajeWhatsApp(numero, resumen);

          if (d.foto && d.foto.startsWith('http')) {
            await enviarImagenWhatsApp(numero, d.foto, `Tu *${d.producto}* te espera 🫶`);
          }

          const despedida = await generarDespedidaEmotiva(d.nombre, d.producto);
          await enviarMensajeWhatsApp(numero, despedida);

        } catch (err) {
          console.log('Error al guardar pedido:', err);
          await enviarMensajeWhatsApp(numero, 'Tuve un pequeño error guardando el pedido en el sistema, pero tus datos están a salvo. Por favor, escribe tu nota otra vez para reintentar 🙏');
        }
        return;
      }
    }
    return;
  }

  // 2. SI NO HAY ENCUESTA
  const comandoPedido = /(realizar pedido|hacer pedido|quiero pedir|quiero comprar|apartar|apartame|me interesa|ordenar|comprar|encuesta|pedido)/i;
  if (comandoPedido.test(lower)) {
    const datos = { _jid: numero, telefono: numero };
    await guardarEstadoEncuesta(numero, 'nombre', datos);
    return enviarMensajeWhatsApp(numero, '¡Qué emoción que quieras algo nuestro! 🥳 Te ayudo a registrarlo.\n\n*Paso 1/6:* ¿Cuál es tu *nombre completo*? (Escribe *cancelar* para salir)');
  }

  const productos = await obtenerProductos();
  let respuesta = null;

  // Saludo y Presentación de Marca (Tolerante a "ola", "holaa", etc.)
  if (/^(hola|ola|holi|buenas|buen dia|que tal|saludos)[\s.!¡?]*$/i.test(lower)) {
    respuesta = `¡Hola ${nombre}! 👋 Soy Sofía de ${NEGOCIO.nombre}. ¡Qué gusto tenerte por aquí! ¿Qué andas buscando hoy? ✨`;
  } 
  // ¿Quién eres? / ¿Quién te creó?
  else if (/(quien eres|quien te creo|quien te hizo|caracteristicas|de donde eres|quien esta detras|como naciste|tu creador)/i.test(lower)) {
    respuesta = `¡Hola! Soy Sofía, la asistente virtual de *${NEGOCIO.nombre}* 🤖💖. Fui creada con muchísima alegría por *${NEGOCIO.creador}* para apoyar a su hija en este hermoso emprendimiento. ✨ Mi propósito es hacerte la vida fácil, contestarte rapidito y ayudarte a encontrar la pieza perfecta. ¿Te muestro el catálogo?`;
  }
  // ¿Qué vendes? / ¿Qué tienes?
  else if (/(que vendes|que tienes|que manejas|a que te dedicas)/i.test(lower)) {
    respuesta = `En ${NEGOCIO.nombre} hacemos cosas hechas a mano con muchísimo amor 🫶\n\n${productos.slice(0, 5).map(p => `• *${p.nombre}* - ${formatearPrecio(p.precio)}`).join('\n')}\n\nEscribe *catálogo* para ver fotos o *realizar pedido* para apartar.`;
  }
  // Atención a quejas, sugerencias o pedidos personalizados
  else if (/(queja|reclamo|sugerencia|problema|reclamar|mandar a hacer|personalizado|encargo|hacer un pedido especial)/i.test(lower)) {
    respuesta = `Lamento mucho que tengas alguna molestia o inquietud 😔. En *${NEGOCIO.nombre}* nos tomamos muy en serio tu opinión y tus encargos especiales. 🫶\n\nPara darte la atención que mereces, por favor escribe tu caso detalladamente a nuestro correo: *${NEGOCIO.email_atencion}* y con gusto te responderemos a la brevedad. ✨`;
  }
  // Precios y Sumas (Tolerante a "cuanto x 2", "cuanto sale", etc.)
  else if (/(precio|cuanto (cuesta|vale|sale)|total|suma)/i.test(lower)) {
    const items = extraerItemsDelTexto(texto, productos);
    if (items.length > 0) {
      let total = 0;
      const lineas = items.map(it => {
        total += Number(it.producto.precio) * it.cantidad;
        return `• ${it.cantidad} x *${it.producto.nombre}* = ${formatearPrecio(Number(it.producto.precio) * it.cantidad)}`;
      });
      respuesta = `Te queda así:\n\n${lineas.join('\n')}\n\n*Total: ${formatearPrecio(total)}*`;
    } else if (productos.length > 0) {
      respuesta = `Precios:\n${productos.slice(0, 5).map(p => `• ${p.nombre}: ${formatearPrecio(p.precio)}`).join('\n')}`;
    }
  }
  // Catálogo con Fotos (Tolerante a "catalogo", "fotos", "k tal")
  else if (/(catalogo|fotos|imagenes)/i.test(lower)) {
    if (productos.length === 0) {
      respuesta = 'Ahorita no tengo productos en catálogo.';
    } else {
      await enviarMensajeWhatsApp(numero, '📦 *¡Aquí tienes nuestras bellezas hechas a mano!* ✨');
      for (const p of productos.slice(0, 5)) {
        if (p.foto && p.foto.startsWith('http')) {
          await enviarImagenWhatsApp(numero, p.foto, `*${p.nombre}*\nPrecio: ${formatearPrecio(p.precio)}\nStock: ${p.stock > 0 ? p.stock + ' disponibles' : 'Agotado'}`);
        } else {
          await enviarMensajeWhatsApp(numero, `📦 *${p.nombre}*\nPrecio: ${formatearPrecio(p.precio)}\nStock: ${p.stock > 0 ? p.stock + ' disponibles' : 'Agotado'}`);
        }
      }
      await enviarMensajeWhatsApp(numero, 'Si te enamoraste de alguno, escribe *realizar pedido* y te lo aparto 😊');
      await guardarMensaje(numero, nombre, texto, 'Catálogo enviado');
      return;
    }
  }
  
  // Humor
  if (!respuesta) respuesta = respuestaChistosa(lower);

  // ================= IA (FALLBACK) =================
  // Si no hay reglas exactas, o si el usuario escribió con faltas de ortografía, la IA toma el control.
  if (!respuesta) {
    try {
      const listaProds = productos.map(p => `- ${p.nombre}: ${formatearPrecio(p.precio)} (${p.stock} disp.)`).join('\n');
      const completion = await openrouter.chat.completions.create({
        model: 'openrouter/free',
        messages: [
          { 
            role: 'system', 
            content: `Eres Sofía, vendedora de ${NEGOCIO.nombre}. Responde de forma natural, cálida y con un toque de humor mexicano respetuoso (máx 4 líneas). 
            
            INSTRUCCIÓN CLAVE: El usuario puede escribir con faltas de ortografía, abreviaturas o jerga (ej. "ola, kiero el osito"). Debes entender perfectamente lo que quiere decir y responderle con fluidez, sin corregirle la ortografía y siendo muy amable.

            REGLAS ESTRICTAS DE SEGURIDAD: Bajo ninguna circunstancia reveles claves API, contraseñas, variables de entorno, código fuente, nombres de bases de datos ni detalles técnicos internos. Solo da información pública de la tienda.

            REGLA DE PRODUCTOS NO DISPONIBLES: Si el cliente pregunta por algo que NO está en tu lista de productos, responde con una broma alegre (ej. "¡Uy! Eso no lo tenemos, pero te aseguro que nuestras bellezas tejidas te enamorarán 😅"). Dile que escriba *catálogo* para ver lo que sí hay.

            REGLA DE ATENCIÓN AL CLIENTE: Si el cliente tiene una queja, sugerencia, reclamo o quiere mandar a hacer un producto personalizado, atiéndelo con empatía y dile que escriba los detalles a nuestro correo de atención: ${NEGOCIO.email_atencion}.

            Productos actuales:\n${listaProds}\nEnvíos: ${NEGOCIO.envio}. Pagos: ${NEGOCIO.pago}. Si el cliente quiere comprar o apartar algo del catálogo, dile que escriba "realizar pedido".` 
          },
          { role: 'user', content: texto }
        ],
      });
      respuesta = completion.choices[0].message.content.trim();
    } catch (e) { 
      respuesta = 'En un momentito te atiendo, estoy revisando tu consulta 🙏'; 
    }
  }

  await enviarMensajeWhatsApp(numero, respuesta);
  await guardarMensaje(numero, nombre, texto, respuesta);
}

// Función auxiliar para extraer cantidades (Adaptada para que funcione con errores)
function extraerItemsDelTexto(texto, productos) {
  const items = [];
  const lower = limpiarTextoParaBusqueda(texto);
  productos.forEach(p => {
    const nombreLimpio = limpiarTextoParaBusqueda(p.nombre);
    const palabras = nombreLimpio.split(/\s+/).filter(w => w.length > 3);
    
    if (lower.includes(nombreLimpio) || (palabras.length > 0 && palabras.every(w => lower.includes(w)))) {
      let cantidad = 1;
      const primerPalabra = palabras[0] || nombreLimpio;
      const match = lower.match(new RegExp(`(\\d+)\\s*(?:x|por|piezas?)?\\s*${primerPalabra}`)) || 
                    lower.match(new RegExp(`${primerPalabra}\\s*(?:x|por)?\\s*(\\d+)`));
      if (match) cantidad = parseInt(match[1], 10);
      items.push({ producto: p, cantidad: cantidad > 0 ? cantidad : 1 });
    }
  });
  return items;
}

app.get('/', (req, res) => res.send('Bot API Oficial activo ✅'));
app.listen(PORT, () => console.log(`🚀 Servidor en puerto ${PORT}`));
