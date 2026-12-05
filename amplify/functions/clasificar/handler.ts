import { tiposDe, categoriaDeTipo } from '../shared/rubros';
import { S3Client, GetObjectCommand } from '@aws-sdk/client-s3';
// Converse API: el mismo código sirve para Amazon Nova y para Claude; solo cambia MODEL_ID.
import { BedrockRuntimeClient, ConverseCommand } from '@aws-sdk/client-bedrock-runtime';

const s3 = new S3Client({});
const bedrock = new BedrockRuntimeClient({});

export const CATEGORIAS = [
  'Ropa', 'Zapatos', 'Carteras y bolsos', 'Accesorios', 'Relojes y joyería',
  'Perfumes y belleza', 'Electrónica', 'Hogar', 'Juguetes', 'Otros',
];
export const PUBLICOS = ['Mujer', 'Hombre', 'Niños', 'Unisex'];
const MAX_FOTOS = 8;

export const CONDICIONES = ['nuevo_etiqueta', 'nuevo', 'caja_abierta', 'como_nuevo', 'usado'];

type Resultado = { i: number; tipo?: string; categoria?: string; publico?: string; nombre?: string; marca?: string; costo?: number; talla?: string; condicion?: string; descripcion?: string };

async function leerFoto(path: string): Promise<Uint8Array> {
  if (!path.startsWith('productos/')) throw new Error('Ruta no permitida');
  const obj = await s3.send(new GetObjectCommand({ Bucket: process.env.BUCKET_NAME, Key: path }));
  return obj.Body!.transformToByteArray();
}

/** Fotos de un mismo producto (un grupo): un solo resultado con el artículo que se ve en todas. */
const PREFIJO_GRUPO = (n: number) => `IMPORTANTE: estas ${n} fotos son del MISMO producto, desde distintos ángulos. Alguna puede mostrarlo puesto en una persona, en un auto o junto a otros objetos.
El producto es el artículo que aparece en TODAS o en la mayoría de las fotos (por ejemplo, un bolso que se ve en cada foto), no la ropa de la persona ni los objetos del fondo que salen en una sola foto.
Responde UN solo objeto con "i": 0 que describa ese producto; puedes tomar la marca, la talla o el precio de cualquiera de las fotos.

`;

function prompt(n: number, ingles: boolean, rubro?: string | null, grupo = false): string {
  const tipos = tiposDe(rubro).map(([t]) => t);
  const nombre = ingles
    ? '- "nombre": nombre corto de venta EN INGLÉS (la tienda vende a clientes de EE. UU.), de 2 a 6 palabras, que describa tipo, estilo y color, sin la marca (ej. "Wide leg drawstring jeans", "Black running sneakers").'
    : '- "nombre": nombre corto de venta en español, de 2 a 6 palabras, que describa tipo, estilo y color, sin la marca (ej. "Jean wide leg con cordón", "Zapatillas running negras").';
  return `Eres el asistente de una tienda ${ingles ? 'de Estados Unidos' : 'en Perú que revende productos traídos de Estados Unidos'}. Te paso ${n} foto(s) de producto, en orden, numeradas desde 0.
${grupo ? 'Responde un solo objeto, del producto que se ve en todas las fotos, con:\n- "i": 0' : 'Para cada foto responde un objeto con:\n- "i": el número de la foto'}
- "tipo": el tipo de producto, exactamente uno de: ${tipos.join(', ')}; si no es ninguno, ""
- "categoria": exactamente una de: ${CATEGORIAS.join(', ')}
- "publico": exactamente uno de: ${PUBLICOS.join(', ')} (usa Unisex si no se distingue)
${nombre}
- "marca": la marca si se ve su logo o diseño característico, o si su nombre está escrito en el producto, la caja, la bolsa, el estuche o la etiqueta (ej. "GUESS" impreso en la caja); si no, "".
- "costo": el precio en dólares que se lee en la etiqueta de precio de la tienda (si hay varios, el más bajo o el de liquidación), como número; si no se ve claro, null.
- "talla": la talla si se lee en la etiqueta o en el producto (ej. "8", "M", "32x30"); si no, "". Las medidas en pulgadas escríbelas con "pulg" (ej. 16 pulg), nunca con comillas.
- "condicion": exactamente una de: ${CONDICIONES.join(', ')}. Usa nuevo_etiqueta si se ve la etiqueta de la tienda colgando; caja_abierta si está en su caja abierta; si no estás segura, "".
- Si el producto está dentro de su caja o estuche, el "nombre", el "tipo" y la "descripcion" son del PRODUCTO (collar, pulsera, reloj, perfume…), nunca de la caja; la caja solo se menciona en la descripción ("viene en su caja original").
- "descripcion": 1 o 2 frases cortas para vender, ${ingles ? 'EN INGLÉS' : 'en español'}, solo con lo que se ve (tipo, color, estilo, detalles, si trae caja o etiqueta). No inventes materiales, medidas ni que es original.
Responde solo con un arreglo JSON, por ejemplo: [{"i":0,"tipo":"Zapatos","categoria":"Zapatos","publico":"Mujer","nombre":"Mocasines rosados con lazo","marca":"","costo":19.99,"talla":"8","condicion":"nuevo_etiqueta","descripcion":"Mocasines rosados con lazo, nuevos con etiqueta. Cómodos para el día a día."}]`;
}

function limpiar(arr: unknown, n: number): Resultado[] {
  if (!Array.isArray(arr)) return [];
  return arr
    .filter((r): r is Resultado => !!r && typeof r === 'object' && Number.isInteger(Number((r as Resultado).i)))
    .map((r) => ({
      i: Number(r.i),
      tipo: categoriaDeTipo(String(r.tipo)) ? String(r.tipo) : undefined,
      // Si la IA dio un tipo conocido, la categoría sale de él (así nunca se contradicen)
      categoria: categoriaDeTipo(String(r.tipo)) || (CATEGORIAS.includes(String(r.categoria)) ? String(r.categoria) : undefined),
      publico: PUBLICOS.includes(String(r.publico)) ? String(r.publico) : undefined,
      nombre: typeof r.nombre === 'string' && r.nombre.trim() ? r.nombre.trim().slice(0, 80) : undefined,
      marca: typeof r.marca === 'string' && r.marca.trim() ? r.marca.trim().slice(0, 40) : undefined,
      costo: typeof r.costo === 'number' && r.costo > 0 && r.costo < 10000 ? Math.round(r.costo * 100) / 100 : undefined,
      talla: typeof r.talla === 'string' && r.talla.trim() ? r.talla.trim().slice(0, 12) : undefined,
      condicion: CONDICIONES.includes(String(r.condicion)) ? String(r.condicion) : undefined,
      descripcion: typeof r.descripcion === 'string' && r.descripcion.trim() ? r.descripcion.trim().slice(0, 300) : undefined,
    }))
    .filter((r) => r.i >= 0 && r.i < n);
}

// ---------- Dictado por voz ----------
const MAX_TEXTOS = 40;
type Dictado = { i: number; tipo?: string; nombre?: string; marca?: string; precio?: number; moneda?: string; costo?: number; stock?: number; talla?: string; condicion?: string; categoria?: string; publico?: string; descripcion?: string };

function promptDictado(textos: string[], ingles: boolean, moneda: string, rubro?: string | null): string {
  const tipos = tiposDe(rubro).map(([t]) => t);
  return `Eres el asistente de una vendedora ${ingles ? 'de Estados Unidos' : 'en Perú'}. Ella fue mirando sus productos y dictó por voz un texto por producto (puede tener errores del reconocimiento de voz). Los precios de su tienda están en ${moneda === 'PEN' ? 'soles' : 'dólares'}.
Para cada texto responde un objeto con:
- "i": el número del texto
- "tipo": el tipo de producto que dijo, exactamente uno de: ${tipos.join(', ')}; si no es ninguno, ""
- "nombre": nombre corto de venta ${ingles ? 'EN INGLÉS' : 'en español'}, de 2 a 6 palabras (tipo, estilo, color), sin la marca ni el precio
- "marca": la marca si la dijo, con su ortografía correcta (ej. "gues" → "Guess", "maicol cors" → "Michael Kors", "bat an bodi" → "Bath & Body Works"); si no, ""
- "precio": el precio de venta que dijo, como número; si no dijo precio, null
- "moneda": "PEN" si dijo soles, "USD" si dijo dólares, null si no dijo la moneda
- "costo": lo que le costó en dólares si lo dijo ("me costó 20 dólares", "la etiqueta dice 19.99"), como número; si no, null
- "stock": cuántas unidades tiene si lo dijo ("tengo 3", "son 2", "quedan 5"), como número entero; si no, null
- "talla": la talla si la dijo; si no, ""
- "condicion": exactamente una de: ${CONDICIONES.join(', ')} según lo que dijo (nueva con etiqueta, nueva, caja abierta, como nueva, usada); si no lo dijo, ""
- "categoria": exactamente una de: ${CATEGORIAS.join(', ')}
- "publico": exactamente uno de: ${PUBLICOS.join(', ')} (Unisex si no se sabe)
- "descripcion": 1 o 2 frases cortas para vender, ${ingles ? 'EN INGLÉS' : 'en español'}, solo con lo que ella dijo. No inventes nada.
Textos:
${textos.map((t, i) => `${i}: ${t}`).join('\n')}
Responde solo con un arreglo JSON con un objeto por texto, en el mismo orden.`;
}

function limpiarDictado(arr: unknown, n: number): Dictado[] {
  if (!Array.isArray(arr)) return [];
  const num = (v: unknown, max: number) => (typeof v === 'number' && v > 0 && v < max ? Math.round(v * 100) / 100 : undefined);
  const txt = (v: unknown, max: number) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : undefined);
  return arr
    .filter((r): r is Dictado => !!r && typeof r === 'object' && Number.isInteger(Number((r as Dictado).i)))
    .map((r) => ({
      i: Number(r.i),
      tipo: categoriaDeTipo(String(r.tipo)) ? String(r.tipo) : undefined,
      nombre: txt(r.nombre, 80), marca: txt(r.marca, 40), talla: txt(r.talla, 12), descripcion: txt(r.descripcion, 300),
      precio: num(r.precio, 100000), moneda: r.moneda === 'PEN' || r.moneda === 'USD' ? r.moneda : undefined,
      costo: num(r.costo, 10000), stock: typeof r.stock === 'number' && r.stock >= 0 && r.stock < 100000 ? Math.floor(r.stock) : undefined,
      condicion: CONDICIONES.includes(String(r.condicion)) ? String(r.condicion) : undefined,
      categoria: categoriaDeTipo(String(r.tipo)) || (CATEGORIAS.includes(String(r.categoria)) ? String(r.categoria) : undefined),
      publico: PUBLICOS.includes(String(r.publico)) ? String(r.publico) : undefined,
    }))
    .filter((r) => r.i >= 0 && r.i < n);
}

function leerArreglo(texto: string): unknown {
  const inicio = texto.indexOf('['), fin = texto.lastIndexOf(']');
  const crudo = texto.slice(inicio, fin + 1);
  try { return JSON.parse(crudo); } catch { /* se intenta reparar abajo */ }
  // Medidas en pulgadas copiadas de la caja (16"18"+2") rompen el JSON: la comilla después de un número
  // que no cierra el texto se cambia por "pulg". Si aun así falla, se descarta.
  try { return JSON.parse(crudo.replace(/(\d)\s*"(?!\s*[,}\]:])/g, '$1 pulg')); } catch { return []; }
}

async function interpretarDictado(args: { textos?: (string | null)[] | null; idioma?: string | null; moneda?: string | null; rubro?: string | null }) {
  const textos = (args.textos ?? []).filter((t): t is string => !!t && !!t.trim()).map((t) => t.trim().slice(0, 600)).slice(0, MAX_TEXTOS);
  if (!textos.length) return JSON.stringify([]);
  const res = await bedrock.send(new ConverseCommand({
    modelId: process.env.MODEL_ID,
    messages: [{ role: 'user', content: [{ text: promptDictado(textos, args.idioma === 'en', args.moneda === 'PEN' ? 'PEN' : 'USD', args.rubro) }] }],
    inferenceConfig: { maxTokens: 4096, temperature: 0 },
  }));
  const texto: string = (res.output?.message?.content ?? []).map((c: { text?: string }) => c.text ?? '').join('');
  if (res.stopReason === 'max_tokens') throw new Error('Respuesta de dictado incompleta. Reduce el lote.');
  const resultados = limpiarDictado(leerArreglo(texto), textos.length);
  if (resultados.length !== textos.length || new Set(resultados.map(r => r.i)).size !== textos.length) {
    throw new Error('La IA no devolvió todos los productos del dictado.');
  }
  return JSON.stringify(resultados);
}

// ---------- Traducción de productos (tienda en dos idiomas) ----------
async function traducirTextos(args: { textos?: (string | null)[] | null; a?: string | null }) {
  const textos = (args.textos ?? []).map((t) => String(t ?? '').slice(0, 600)).slice(0, 60);
  if (!textos.some((t) => t.trim())) return JSON.stringify(textos.map(() => ''));
  const idioma = args.a === 'es' ? 'español (de Perú)' : 'inglés (de EE. UU.)';
  const prompt = `Traduce al ${idioma} estos textos de productos de una tienda de ropa y accesorios. Son nombres cortos y descripciones de venta.
- Mantén igual las marcas, tallas, códigos, números y precios.
- Nombres: cortos y naturales, como en una tienda (ej. "Cartera negra con cadena" → "Black chain-strap handbag").
- Si un texto está vacío, devuelve "".
Responde SOLO con un arreglo JSON de ${textos.length} textos, en el mismo orden.
Textos:
${JSON.stringify(textos)}`;
  const res = await bedrock.send(new ConverseCommand({
    modelId: process.env.MODEL_ID,
    messages: [{ role: 'user', content: [{ text: prompt }] }],
    inferenceConfig: { maxTokens: 4096, temperature: 0 },
  }));
  const texto: string = (res.output?.message?.content ?? []).map((c: { text?: string }) => c.text ?? '').join('');
  const arr = leerArreglo(texto);
  const salida = Array.isArray(arr) && arr.length === textos.length ? arr.map((x, i) => (textos[i].trim() ? String(x ?? '').slice(0, 600) : '')) : [];
  return JSON.stringify(salida);
}

// ---------- Fotos ----------
type EventoIA = { fieldName?: string; arguments: { paths?: (string | null)[] | null; idioma?: string | null; textos?: (string | null)[] | null; moneda?: string | null; rubro?: string | null; grupo?: boolean | null } };

export const handler = async (event: EventoIA) => {
  if (event.fieldName === 'agruparFotos') {
    const paths = event.arguments.paths;
    if (!paths?.length || paths.length > 20 || paths.some(p => !p?.startsWith('productos/'))) throw new Error('Envía entre 1 y 20 fotos de productos.');
    const imagenes = await Promise.all(paths.map(p => leerFoto(p!)));
    // Cada foto va precedida de su número ("Foto 3:"): sin etiquetas, con muchas fotos el modelo se corría
    // de posición y mezclaba productos o les cambiaba el nombre (un reloj en el grupo de collares, aretes llamados "espejuelos").
    // Primero describe cada foto y después agrupa: así cada nombre sale de lo que se ve en esas fotos.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const contenido: any[] = imagenes.flatMap((bytes, i): any[] => [{ text: `Foto ${i}:` }, { image: { format: 'jpeg' as const, source: { bytes } } }]);
    const res = await bedrock.send(new ConverseCommand({
      modelId: process.env.MODEL_ID,
      messages: [{role:'user',content:[
        ...contenido,
        {text:`Tienes ${imagenes.length} fotos numeradas de 0 a ${imagenes.length - 1} (el número va justo antes de cada foto). Organízalas en productos físicos individuales.

Paso 1: describe cada foto en 3 a 6 palabras: qué producto es (reloj, collar, pulsera, aretes, cartera, clips…), su color y su detalle distintivo. Usa el número de la foto tal cual.
Paso 2: agrupa. Dos fotos van juntas SOLO si muestran claramente el MISMO artículo: mismo tipo de producto, mismo color y mismo diseño (mismo dije o colgante; si hay caja, la misma caja). Un reloj nunca va con collares; aretes nunca con pulseras. Ser de la misma marca (GUESS, Kate Spade, Juicy) o venir en caja no es razón para agrupar. Lo normal es 1 a 6 fotos por producto; si TODAS las fotos muestran el mismo artículo desde distintos ángulos (o puesto en una persona), van todas en un solo grupo. Si una foto muestra solo una caja y no se sabe a qué producto pertenece, déjala fuera. Ante la duda, sepáralas.
El "nombre" es el del producto que se ve en ESAS fotos (según tu descripción del paso 1), en español de Perú y corto, con su color si ayuda: "Reloj lila cuadrado", "Collar con dije de cruz", "Aretes dorados", "Pulsera con charms". Nunca el nombre de la caja.

Devuelve SOLO este JSON:
{"fotos":[{"i":0,"ve":"reloj lila de correa de silicona"}],"grupos":[{"nombre":"Reloj lila cuadrado","indices":[0,2]}]}
Cada índice puede aparecer en un solo grupo. Incluye grupos de una sola foto si muestran un producto.`},
      ]}],
      inferenceConfig:{maxTokens:3000,temperature:0},
    }), { abortSignal: AbortSignal.timeout(27000) });
    const texto=(res.output?.message?.content??[]).map(c=>'text' in c?c.text:'').join('');
    let arr: unknown[] = [];
    // Formato nuevo: {"fotos":[...],"grupos":[...]}. Se aceptan también un arreglo suelto de grupos.
    const ig = texto.indexOf('"grupos"');
    if (ig >= 0) { const leido = leerArreglo(texto.slice(ig)); if (Array.isArray(leido)) arr = leido; }
    if (!arr.length) { const leido = leerArreglo(texto); if (Array.isArray(leido)) arr = leido.filter((g) => g && typeof g === 'object' && 'indices' in (g as object)); }
    // Respuesta cortada o mal formada (pasa con muchas fotos): se rescatan los grupos que sí llegaron completos.
    if(!arr.length){
      arr=[...texto.matchAll(/\{[^{}]*"indices"\s*:\s*\[[\d,\s]*\][^{}]*\}/g)].flatMap(m=>{try{return [JSON.parse(m[0])];}catch{return [];}});
    }
    if(!arr.length) throw new Error(res.stopReason==='max_tokens'?'La agrupación quedó incompleta.':'Respuesta de agrupación inválida');
    return JSON.stringify(arr);
  }
  if (event.fieldName === 'interpretarDictado') return interpretarDictado(event.arguments);
  if (event.fieldName === 'traducirTextos') return traducirTextos(event.arguments as { textos?: (string | null)[] | null; a?: string | null });
  const paths = (event.arguments.paths ?? []).filter((p): p is string => !!p).slice(0, MAX_FOTOS);
  if (!paths.length) return JSON.stringify([]);

  const imagenes = await Promise.all(paths.map(leerFoto));
  const res = await bedrock.send(new ConverseCommand({
    modelId: process.env.MODEL_ID,
    messages: [{
      role: 'user',
      content: [
        // Número antes de cada foto, para que "i" no se corra de posición.
        ...imagenes.flatMap((bytes, i): any[] => [{ text: `Foto ${i}:` }, { image: { format: 'jpeg' as const, source: { bytes } } }]),
        { text: (event.arguments.grupo && paths.length > 1 ? PREFIJO_GRUPO(paths.length) : '') + prompt(paths.length, event.arguments.idioma === 'en', event.arguments.rubro, !!event.arguments.grupo && paths.length > 1) },
      ],
    }],
    inferenceConfig: { maxTokens: 2048, temperature: 0 },
  }));

  const texto: string = (res.output?.message?.content ?? []).map((c: { text?: string }) => c.text ?? '').join('');
  return JSON.stringify(limpiar(leerArreglo(texto), paths.length));
};
