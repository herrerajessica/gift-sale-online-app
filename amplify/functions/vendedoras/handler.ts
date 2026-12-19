// Cuentas asistidas y tiendas hijas.
// - Una vendedora sin correo entra con un usuario ("verdurasrosa") y una contraseña. Cognito pide un correo:
//   se usa uno interno que no existe (<usuario>@vendedoras.showroomcito.com) y que ella nunca ve.
// - Las crea la administración (SUPERADMIN) o una tienda "madre": toda tienda aprobada con correo propio
//   puede crear tiendas hijas (Free hasta 3, Básico hasta 10). Las hijas no pueden crear hijas.
// - La madre le da contraseña nueva a su hija y puede independizarla: la hija pasa a entrar con su propio correo
//   (confirmado con un código que le llega por correo) y deja de depender de la madre.
import { createHash, randomInt, randomUUID } from 'node:crypto';
import {
  AdminCreateUserCommand, AdminSetUserPasswordCommand, AdminUpdateUserAttributesCommand,
  CognitoIdentityProviderClient, ListUsersCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import { DeleteCommand, GetCommand, PutCommand, QueryCommand, ScanCommand, UpdateCommand } from '@aws-sdk/lib-dynamodb';
import { leerRelacion, originalVendible, espejo, costoReventa, precioDuena } from '../shared/reventa';
import { ddb, TIENDA, PRODUCTO, CONFIANZA, leerTienda, subDe } from '../shared/tablas';
import { enviarCorreo } from '../shared/correo';

export const DOMINIO = 'vendedoras.showroomcito.com';
const cognito = new CognitoIdentityProviderClient({});
const POOL = () => process.env.USER_POOL_ID;

type Identidad = { sub?: string; groups?: string[] | null } | null | undefined;
type Evento = { arguments: { accion?: string; datos?: string | null }; identity?: Identidad };
type Item = Record<string, any>;

const fallo = (m: string): never => { throw new Error(m); };
const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{1,38})[a-z0-9]$/;
const RESERVADOS = new Set(['admin', 'panel', 'api', 'www', 'tienda', 'vitrina', 'login', 'registro', 'soporte']);
const PALABRAS = ['Sol', 'Luna', 'Mar', 'Rio', 'Flor', 'Lima', 'Cielo', 'Nube', 'Palta', 'Mango', 'Fresa', 'Coco', 'Lucuma', 'Maiz', 'Cafe', 'Rosa'];
const MINUS = ['casa', 'feria', 'tienda', 'puesto', 'venta', 'barrio', 'ropa', 'mesa'];
/** Cuántas tiendas hijas puede tener una tienda según su plan (la administración no tiene límite). */
export const LIMITE_HIJAS: Record<string, number> = { free: 3, basico: 10, pro: 30, plus: 30 };

export const esAsistida = (email: unknown) => String(email || '').toLowerCase().endsWith('@' + DOMINIO);
const correoValido = (s: string) => s.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);

/** Contraseña fácil de dictar por WhatsApp que cumple la política (mayúscula, minúscula, número y símbolo). */
export function claveNueva() {
  return `${PALABRAS[randomInt(PALABRAS.length)]}-${String(randomInt(1000, 10000))}-${MINUS[randomInt(MINUS.length)]}`;
}
export const usuarioLimpio = (s: unknown) => String(s || '').trim().toLowerCase().normalize('NFD')
  .replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '').slice(0, 30);

async function existeCorreo(email: string) {
  const r = await cognito.send(new ListUsersCommand({ UserPoolId: POOL(), Filter: `email = "${email.replace(/"/g, '')}"`, Limit: 1 }));
  return !!(r.Users && r.Users.length);
}

async function hijasDe(madre: string) {
  const items: Item[] = [];
  let ExclusiveStartKey: Record<string, unknown> | undefined;
  do {
    const r = await ddb.send(new ScanCommand({
      TableName: TIENDA(), FilterExpression: 'madre = :m', ExpressionAttributeValues: { ':m': madre }, ExclusiveStartKey,
    }));
    items.push(...((r.Items || []) as Item[]));
    ExclusiveStartKey = r.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return items;
}

async function productosDe(tienda: string) {
  const items: Item[] = []; let ExclusiveStartKey: Record<string, unknown> | undefined;
  do {
    const r = await ddb.send(new QueryCommand({
      TableName: PRODUCTO(), IndexName: 'byTienda', KeyConditionExpression: 'tiendaId = :t',
      ExpressionAttributeValues: { ':t': tienda }, ExclusiveStartKey,
    }));
    items.push(...((r.Items || []) as Item[])); ExclusiveStartKey = r.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return items;
}

async function contarProductos(tienda: string) {
  let n = 0; let ExclusiveStartKey: Record<string, unknown> | undefined;
  do {
    const r = await ddb.send(new QueryCommand({
      TableName: PRODUCTO(), IndexName: 'byTienda', KeyConditionExpression: 'tiendaId = :t',
      ExpressionAttributeValues: { ':t': tienda }, Select: 'COUNT', ExclusiveStartKey,
    }));
    n += r.Count || 0; ExclusiveStartKey = r.LastEvaluatedKey;
  } while (ExclusiveStartKey);
  return n;
}

type Quien = { sub: string; superadmin: boolean };

/** La tienda madre debe ser de quien llama (o la administración), tener correo propio y no ser hija. */
async function madreAutorizada(id: string, q: Quien, paraCrear: boolean) {
  const t = await leerTienda(String(id || ''));
  if (!t) return fallo('La tienda no existe');
  if (!q.superadmin && subDe(t.owner) !== q.sub) fallo('No autorizado');
  if (t.madre || esAsistida(t.email)) fallo('Una tienda hija no puede crear tiendas hijas');
  if (paraCrear && !q.superadmin && t.estado !== 'aprobada') fallo('Tu tienda debe estar aprobada para crear tiendas hijas');
  return t;
}

/** La hija debe ser de una madre de quien llama (o la administración, que maneja todas las cuentas asistidas). */
async function hijaAutorizada(id: string, q: Quien) {
  const h = await leerTienda(String(id || ''));
  if (!h) return fallo('La tienda no existe');
  if (!q.superadmin) {
    const m = h.madre ? await leerTienda(String(h.madre)) : null;
    if (!m || subDe(m.owner) !== q.sub) fallo('No autorizado');
  }
  return h;
}

async function crear(d: Item, q: Quien) {
  const madre = d.madre ? await madreAutorizada(String(d.madre), q, true) : null;
  if (!madre && !q.superadmin) fallo('No autorizado');
  if (madre && !q.superadmin) {
    const limite = LIMITE_HIJAS[String(madre.plan || 'free')] ?? 3;
    if ((await hijasDe(madre.id)).length >= limite) fallo(`Tu plan permite hasta ${limite} tiendas hijas. Mejora tu plan para crear más.`);
  }
  const nombre = String(d.nombre || '').trim().slice(0, 60);
  const slug = String(d.slug || '').trim().toLowerCase();
  const usuario = usuarioLimpio(d.usuario || slug);
  const whatsapp = String(d.whatsapp || '').trim().slice(0, 30);
  // La hija usa la misma moneda que su madre: así pueden ser tiendas de confianza.
  const esUS = madre ? madre.pais === 'US' : d.pais === 'US';
  const moneda = madre ? (madre.moneda === 'USD' ? 'USD' : (esUS ? 'USD' : 'PEN')) : (esUS ? 'USD' : 'PEN');
  if (!nombre) fallo('Escribe el nombre de la tienda');
  if (!SLUG_RE.test(slug) || RESERVADOS.has(slug)) fallo('El enlace debe tener entre 3 y 40 letras, números o guiones');
  if (usuario.length < 3) fallo('El usuario debe tener al menos 3 letras o números');
  if (await leerTienda(slug)) fallo('Ese enlace ya lo usa otra tienda. Prueba con otro.');
  const email = `${usuario}@${DOMINIO}`;
  if (await existeCorreo(email)) fallo('Ese usuario ya existe. Prueba con otro.');

  const clave = claveNueva();
  const r = await cognito.send(new AdminCreateUserCommand({
    UserPoolId: POOL(), Username: email, MessageAction: 'SUPPRESS',
    UserAttributes: [{ Name: 'email', Value: email }, { Name: 'email_verified', Value: 'true' }],
  }));
  const sub = (r.User?.Attributes || []).find((a) => a.Name === 'sub')?.Value || '';
  const username = r.User?.Username || email;
  // Contraseña definitiva: entra directo, sin pantalla de "crea una contraseña nueva".
  await cognito.send(new AdminSetUserPasswordCommand({ UserPoolId: POOL(), Username: username, Password: clave, Permanent: true }));
  const ahora = new Date().toISOString();
  await ddb.send(new PutCommand({
    TableName: TIENDA(),
    Item: {
      id: slug, __typename: 'Tienda', nombre, whatsapp, email, owner: `${sub}::${username}`,
      pais: esUS ? 'US' : 'PE', moneda, ...(moneda === 'PEN' ? { tipoCambio: madre?.tipoCambio ?? 3.46 } : {}),
      rubro: String(d.rubro || madre?.rubro || 'moda'),
      // Nace aprobada y en Free; la administración puede suspenderla desde su panel.
      estado: 'aprobada', plan: 'free', ...(madre ? { madre: madre.id } : {}), createdAt: ahora, updatedAt: ahora,
    },
    ConditionExpression: 'attribute_not_exists(id)',
  }));
  // Madre e hija quedan conectadas como tiendas de confianza desde el inicio (sin invitación).
  if (madre) {
    const [a, b] = madre.id < slug ? [madre.id, slug] : [slug, madre.id];
    await ddb.send(new PutCommand({
      TableName: CONFIANZA(),
      Item: { id: `${a}|${b}`, __typename: 'Confianza', tiendaA: a, tiendaB: b, invita: madre.id, estado: 'aceptada', createdAt: ahora, updatedAt: ahora },
    }));
  }
  return { usuario, clave, slug, nombre };
}

async function listar(d: Item, q: Quien) {
  const madre = await madreAutorizada(String(d.madre || ''), q, false);
  const hijas = await hijasDe(madre.id);
  const lista = await Promise.all(hijas.map(async (h) => ({
    id: h.id, nombre: h.nombre, conectada: await conectadas(madre.id, h.id), usuario: esAsistida(h.email) ? String(h.email).split('@')[0] : '',
    whatsapp: h.whatsapp || '', estado: h.estado || 'pendiente', plan: h.plan || 'free',
    productos: await contarProductos(h.id), creada: h.createdAt || '',
    independizando: h.indepCorreo && Number(h.indepVence) > Date.now() ? h.indepCorreo : '',
  })));
  lista.sort((a, b) => String(b.creada).localeCompare(String(a.creada)));
  return { hijas: lista, limite: q.superadmin ? null : (LIMITE_HIJAS[String(madre.plan || 'free')] ?? 3) };
}

async function nuevaClave(d: Item, q: Quien) {
  const t = await hijaAutorizada(String(d.tiendaId || ''), q);
  const email = String(t.email || '');
  if (!esAsistida(email)) fallo('Esta vendedora tiene su propio correo: ella cambia su contraseña con "¿Olvidaste tu contraseña?"');
  const clave = claveNueva();
  await cognito.send(new AdminSetUserPasswordCommand({ UserPoolId: POOL(), Username: email, Password: clave, Permanent: true }));
  return { usuario: email.split('@')[0], clave, slug: t.id, nombre: t.nombre };
}

const hashCodigo = (id: string, codigo: string) => createHash('sha256').update(`${id}:${codigo}`).digest('hex');

/** Paso 1: se envía un código al correo de la vendedora para confirmar que es suyo. */
async function independizar(d: Item, q: Quien) {
  const h = await hijaAutorizada(String(d.tiendaId || ''), q);
  if (!esAsistida(h.email)) fallo('Esta tienda ya tiene su propio correo');
  const correo = String(d.correo || '').trim().toLowerCase();
  if (!correoValido(correo) || esAsistida(correo)) fallo('Escribe un correo válido');
  if (await existeCorreo(correo)) fallo('Ese correo ya tiene una cuenta en Showroomcito. Usa otro.');
  const codigo = String(randomInt(100000, 1000000));
  await ddb.send(new UpdateCommand({
    TableName: TIENDA(), Key: { id: h.id },
    UpdateExpression: 'SET indepCorreo = :c, indepHash = :h, indepVence = :v, indepIntentos = :z',
    ExpressionAttributeValues: { ':c': correo, ':h': hashCodigo(h.id, codigo), ':v': Date.now() + 30 * 60e3, ':z': 0 },
  }));
  const ok = await enviarCorreo({
    para: correo, asunto: `Tu código para tu tienda ${h.nombre} en Showroomcito`,
    html: `<div style="font-family:Arial,sans-serif;font-size:15px;color:#16203a"><p>Hola. Para que tu tienda <b>${String(h.nombre).replace(/</g, '&lt;')}</b> entre con este correo, tu código es:</p><p style="font-size:30px;font-weight:700;letter-spacing:6px">${codigo}</p><p>Vence en 30 minutos. Si no lo pediste, ignora este correo.</p></div>`,
  });
  if (!ok) fallo('No se pudo enviar el correo. Revisa que esté bien escrito e intenta de nuevo.');
  return { enviado: true, correo };
}

/** Paso 2: con el código correcto, la hija entra con su correo y deja de depender de la madre. */
async function confirmarIndependencia(d: Item, q: Quien) {
  const h = await hijaAutorizada(String(d.tiendaId || ''), q);
  if (!h.indepCorreo || !h.indepHash) fallo('Primero envía el código a su correo');
  if (Number(h.indepVence) < Date.now()) fallo('El código venció. Envíalo de nuevo.');
  if (Number(h.indepIntentos || 0) >= 5) fallo('Demasiados intentos. Envía un código nuevo.');
  if (hashCodigo(h.id, String(d.codigo || '').trim()) !== h.indepHash) {
    await ddb.send(new UpdateCommand({ TableName: TIENDA(), Key: { id: h.id }, UpdateExpression: 'ADD indepIntentos :uno', ExpressionAttributeValues: { ':uno': 1 } }));
    fallo('El código no es correcto');
  }
  const correo = String(h.indepCorreo);
  if (await existeCorreo(correo)) fallo('Ese correo ya tiene una cuenta en Showroomcito. Usa otro.');
  await cognito.send(new AdminUpdateUserAttributesCommand({
    UserPoolId: POOL(), Username: String(h.email),
    UserAttributes: [{ Name: 'email', Value: correo }, { Name: 'email_verified', Value: 'true' }],
  }));
  await ddb.send(new UpdateCommand({
    TableName: TIENDA(), Key: { id: h.id },
    UpdateExpression: 'SET email = :c, updatedAt = :a REMOVE madre, indepCorreo, indepHash, indepVence, indepIntentos',
    ExpressionAttributeValues: { ':c': correo, ':a': new Date().toISOString() },
  }));
  return { ok: true, correo, slug: h.id, nombre: h.nombre };
}

const parId = (x: string, y: string) => (x < y ? `${x}|${y}` : `${y}|${x}`);
/** Deja a madre e hija conectadas como tiendas de confianza (crea la relación o la vuelve a aceptar). */
async function conectarPar(madre: string, hija: string) {
  const [a, b] = madre < hija ? [madre, hija] : [hija, madre];
  const ahora = new Date().toISOString();
  await ddb.send(new UpdateCommand({
    TableName: CONFIANZA(), Key: { id: `${a}|${b}` },
    UpdateExpression: 'SET tiendaA = :a, tiendaB = :b, invita = if_not_exists(invita, :m), estado = :e, #t = :tn, createdAt = if_not_exists(createdAt, :ahora), updatedAt = :ahora',
    ExpressionAttributeNames: { '#t': '__typename' },
    ExpressionAttributeValues: { ':a': a, ':b': b, ':m': madre, ':e': 'aceptada', ':tn': 'Confianza', ':ahora': ahora },
  }));
}
async function conectadas(madre: string, hija: string) {
  const r = await ddb.send(new GetCommand({ TableName: CONFIANZA(), Key: { id: parId(madre, hija) } }));
  return !!r.Item && r.Item.estado === 'aceptada';
}
/** La madre vuelve a conectar a su hija si la conexión se cortó. */
async function conectar(d: Item, q: Quien) {
  const h = await hijaAutorizada(String(d.tiendaId || ''), q);
  if (!h.madre) fallo('Esa tienda no es hija de otra tienda');
  await conectarPar(String(h.madre), h.id);
  return { ok: true };
}

/** La administración une una tienda sin correo que estaba suelta a una tienda madre (y las conecta como de confianza). */
async function adoptar(d: Item, q: Quien) {
  if (!q.superadmin) fallo('No autorizado');
  const h = await leerTienda(String(d.tiendaId || ''));
  if (!h) return fallo('La tienda no existe');
  if (h.madre) fallo('Esa tienda ya es hija de otra tienda');
  if (!esAsistida(h.email)) fallo('Solo se pueden unir tiendas creadas sin correo');
  const madre = await madreAutorizada(String(d.madre || ''), q, false);
  if (madre.id === h.id) fallo('Una tienda no puede ser hija de sí misma');
  const moneda = (t: Item) => (t.pais !== 'US' && t.moneda === 'PEN' ? 'PEN' : 'USD');
  if (moneda(madre) !== moneda(h)) fallo('Solo se pueden unir tiendas que usan la misma moneda');
  const ahora = new Date().toISOString();
  await ddb.send(new UpdateCommand({ TableName: TIENDA(), Key: { id: h.id }, UpdateExpression: 'SET madre = :m, updatedAt = :a', ExpressionAttributeValues: { ':m': madre.id, ':a': ahora } }));
  const [a, b] = madre.id < h.id ? [madre.id, h.id] : [h.id, madre.id];
  await ddb.send(new UpdateCommand({
    TableName: CONFIANZA(), Key: { id: `${a}|${b}` },
    UpdateExpression: 'SET tiendaA = :a, tiendaB = :b, invita = if_not_exists(invita, :m), estado = :e, #t = :tn, createdAt = if_not_exists(createdAt, :ahora), updatedAt = :ahora',
    ExpressionAttributeNames: { '#t': '__typename' },
    ExpressionAttributeValues: { ':a': a, ':b': b, ':m': madre.id, ':e': 'aceptada', ':tn': 'Confianza', ':ahora': ahora },
  }));
  return { ok: true, madre: madre.id };
}

// ---------- Productos de la madre dentro de una hija: ver, quitar y volver a subir ----------
/** La hija y sus copias que vienen de su madre. */
async function copiasDeMadre(d: Item, q: Quien) {
  const h = await hijaAutorizada(String(d.tiendaId || ''), q);
  if (!h.madre) fallo('Esa tienda no es hija de otra tienda');
  const madre = String(h.madre);
  const copias = (await productosDe(h.id)).filter((p) => p.origenId && String(p.origenTienda) === madre);
  return { h, madre, copias };
}
/** Productos de la madre que se pueden subir a la hija (compartidos con ella, disponibles y que todavía no tiene). */
async function paraSubir(h: Item, madre: string, copias: Item[]) {
  const rel = await leerRelacion(madre, h.id);
  const ok = !!rel && rel.estado === 'aceptada';
  const ya = new Set(copias.map((c) => String(c.origenId)));
  return (await productosDe(madre)).filter((o) => !o.origenId && !ya.has(String(o.id))
    && costoReventa(o) != null && originalVendible({ origenTienda: madre, tiendaId: h.id }, o, ok));
}
async function verCopias(d: Item, q: Quien) {
  const { h, madre, copias } = await copiasDeMadre(d, q);
  const nuevos = await paraSubir(h, madre, copias);
  return {
    nombre: h.nombre || h.id,
    copias: copias.map((c) => ({ id: c.id, nombre: c.nombre || 'Producto', foto: (c.fotosThumb || [])[0] || '', estado: c.estado || 'disponible', precio: c.precio ?? null }))
      .sort((a, b) => String(a.nombre).localeCompare(String(b.nombre), 'es')),
    porSubir: nuevos.length,
  };
}
async function quitarCopias(d: Item, q: Quien) {
  const { copias } = await copiasDeMadre(d, q);
  const pedidos = Array.isArray(d.ids) ? new Set(d.ids.map(String)) : null;
  let quitados = 0, separados = 0;
  for (const c of copias) {
    if (pedidos && !pedidos.has(String(c.id))) continue;
    // Un producto separado espera que se confirme o libere una venta: no se borra.
    if (c.estado === 'apartado') { separados++; continue; }
    await ddb.send(new DeleteCommand({ TableName: PRODUCTO(), Key: { id: c.id } }));
    quitados++;
  }
  return { quitados, separados };
}
async function subirCopias(d: Item, q: Quien) {
  const { h, madre, copias } = await copiasDeMadre(d, q);
  const nuevos = await paraSubir(h, madre, copias);
  const ahora = new Date().toISOString();
  let creados = 0;
  for (const [i, o] of nuevos.entries()) {
    const base = precioDuena(o)!;
    await ddb.send(new PutCommand({
      TableName: PRODUCTO(),
      Item: {
        id: randomUUID(), __typename: 'Producto', owner: h.owner, tiendaId: h.id,
        nombre: o.nombre, descripcion: o.descripcion || '', fotosFull: o.fotosFull || [], fotosThumb: o.fotosThumb || [], ...espejo(o),
        precio: Math.max(1, Math.ceil(base)), margenReventa: 0,
        estado: 'disponible', creado: Date.now() + (nuevos.length - i), origenId: o.id, origenTienda: madre,
        createdAt: ahora, updatedAt: ahora,
      },
    }));
    creados++;
  }
  return { creados };
}

export const handler = async (event: Evento) => {
  const sub = event.identity?.sub;
  if (!sub) fallo('No autorizado');
  const g = event.identity?.groups;
  const q: Quien = { sub: sub!, superadmin: Array.isArray(g) && g.includes('SUPERADMIN') };
  let d: Item = {};
  try { d = JSON.parse(event.arguments.datos || '{}') || {}; } catch { fallo('Datos inválidos'); }
  try {
    switch (event.arguments.accion) {
      case 'crear': return JSON.stringify(await crear(d, q));
      case 'listar': return JSON.stringify(await listar(d, q));
      case 'clave': return JSON.stringify(await nuevaClave(d, q));
      case 'independizar': return JSON.stringify(await independizar(d, q));
      case 'confirmarIndependencia': return JSON.stringify(await confirmarIndependencia(d, q));
      case 'adoptar': return JSON.stringify(await adoptar(d, q));
      case 'conectar': return JSON.stringify(await conectar(d, q));
      case 'copias': return JSON.stringify(await verCopias(d, q));
      case 'quitarCopias': return JSON.stringify(await quitarCopias(d, q));
      case 'subirCopias': return JSON.stringify(await subirCopias(d, q));
      default: return fallo('Acción desconocida');
    }
  } catch (e: any) {
    if (e && e.name === 'ConditionalCheckFailedException') fallo('Ese enlace ya lo usa otra tienda. Prueba con otro.');
    if (e && e.name === 'InvalidPasswordException') fallo('No se pudo crear la contraseña. Intenta de nuevo.');
    if (e && (e.name === 'UsernameExistsException' || e.name === 'AliasExistsException')) fallo('Ese usuario o correo ya existe. Prueba con otro.');
    throw e;
  }
};
