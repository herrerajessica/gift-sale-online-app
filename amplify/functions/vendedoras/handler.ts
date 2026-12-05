// Cuentas asistidas: la administración (SUPERADMIN) crea la cuenta y la tienda de una vendedora que no tiene correo.
// La vendedora entra con un usuario ("verdurasrosa") y una contraseña. Por dentro, Cognito pide un correo:
// se usa uno interno que no existe (<usuario>@vendedoras.showroomcito.com) y que ella nunca ve.
// Si olvida la contraseña, la administración le genera una nueva desde el panel.
import { randomInt } from 'node:crypto';
import {
  AdminCreateUserCommand, AdminSetUserPasswordCommand, CognitoIdentityProviderClient, ListUsersCommand,
} from '@aws-sdk/client-cognito-identity-provider';
import { PutCommand } from '@aws-sdk/lib-dynamodb';
import { ddb, TIENDA, leerTienda } from '../shared/tablas';

export const DOMINIO = 'vendedoras.showroomcito.com';
const cognito = new CognitoIdentityProviderClient({});

type Identidad = { sub?: string; groups?: string[] | null } | null | undefined;
type Evento = { arguments: { accion?: string; datos?: string | null }; identity?: Identidad };

const fallo = (m: string): never => { throw new Error(m); };
const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{1,38})[a-z0-9]$/;
const RESERVADOS = new Set(['admin', 'panel', 'api', 'www', 'tienda', 'vitrina', 'login', 'registro', 'soporte']);
const PALABRAS = ['Sol', 'Luna', 'Mar', 'Rio', 'Flor', 'Lima', 'Cielo', 'Nube', 'Palta', 'Mango', 'Fresa', 'Coco', 'Lucuma', 'Maiz', 'Cafe', 'Rosa'];
const MINUS = ['casa', 'feria', 'tienda', 'puesto', 'venta', 'barrio', 'ropa', 'mesa'];

/** Contraseña fácil de dictar por WhatsApp que cumple la política (mayúscula, minúscula, número y símbolo). */
export function claveNueva() {
  return `${PALABRAS[randomInt(PALABRAS.length)]}-${String(randomInt(1000, 10000))}-${MINUS[randomInt(MINUS.length)]}`;
}
export const usuarioLimpio = (s: unknown) => String(s || '').trim().toLowerCase().normalize('NFD')
  .replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/g, '').slice(0, 30);

async function existeCorreo(email: string) {
  const r = await cognito.send(new ListUsersCommand({ UserPoolId: process.env.USER_POOL_ID, Filter: `email = "${email}"`, Limit: 1 }));
  return !!(r.Users && r.Users.length);
}

async function crear(d: Record<string, any>) {
  const nombre = String(d.nombre || '').trim().slice(0, 60);
  const slug = String(d.slug || '').trim().toLowerCase();
  const usuario = usuarioLimpio(d.usuario || slug);
  const whatsapp = String(d.whatsapp || '').trim().slice(0, 30);
  const esUS = d.pais === 'US';
  if (!nombre) fallo('Escribe el nombre de la tienda');
  if (!SLUG_RE.test(slug) || RESERVADOS.has(slug)) fallo('El enlace debe tener entre 3 y 40 letras, números o guiones');
  if (usuario.length < 3) fallo('El usuario debe tener al menos 3 letras o números');
  if (await leerTienda(slug)) fallo('Ese enlace ya lo usa otra tienda. Prueba con otro.');
  const email = `${usuario}@${DOMINIO}`;
  if (await existeCorreo(email)) fallo('Ese usuario ya existe. Prueba con otro.');

  const clave = claveNueva();
  const r = await cognito.send(new AdminCreateUserCommand({
    UserPoolId: process.env.USER_POOL_ID, Username: email, MessageAction: 'SUPPRESS',
    UserAttributes: [{ Name: 'email', Value: email }, { Name: 'email_verified', Value: 'true' }],
  }));
  const sub = (r.User?.Attributes || []).find((a) => a.Name === 'sub')?.Value || '';
  const username = r.User?.Username || email;
  // Contraseña definitiva: entra directo, sin pantalla de "crea una contraseña nueva".
  await cognito.send(new AdminSetUserPasswordCommand({ UserPoolId: process.env.USER_POOL_ID, Username: username, Password: clave, Permanent: true }));
  const ahora = new Date().toISOString();
  await ddb.send(new PutCommand({
    TableName: TIENDA(),
    Item: {
      id: slug, __typename: 'Tienda', nombre, whatsapp, email, owner: `${sub}::${username}`,
      pais: esUS ? 'US' : 'PE', moneda: esUS ? 'USD' : 'PEN', ...(esUS ? {} : { tipoCambio: 3.46 }), rubro: String(d.rubro || 'moda'),
      // La crea la administración: queda aprobada y con el plan Free.
      estado: 'aprobada', plan: 'free', createdAt: ahora, updatedAt: ahora,
    },
    ConditionExpression: 'attribute_not_exists(id)',
  }));
  return { usuario, clave, slug, nombre };
}

async function nuevaClave(d: Record<string, any>) {
  const t = await leerTienda(String(d.tiendaId || ''));
  if (!t) fallo('La tienda no existe');
  const email = String(t!.email || '');
  if (!email.endsWith('@' + DOMINIO)) fallo('Esta vendedora tiene su propio correo: ella cambia su contraseña con "¿Olvidaste tu contraseña?"');
  const clave = claveNueva();
  await cognito.send(new AdminSetUserPasswordCommand({ UserPoolId: process.env.USER_POOL_ID, Username: email, Password: clave, Permanent: true }));
  return { usuario: email.split('@')[0], clave, slug: t!.id, nombre: t!.nombre };
}

export const handler = async (event: Evento) => {
  const g = event.identity?.groups;
  if (!Array.isArray(g) || !g.includes('SUPERADMIN')) fallo('No autorizado');
  let d: Record<string, any> = {};
  try { d = JSON.parse(event.arguments.datos || '{}') || {}; } catch { fallo('Datos inválidos'); }
  try {
    switch (event.arguments.accion) {
      case 'crear': return JSON.stringify(await crear(d));
      case 'clave': return JSON.stringify(await nuevaClave(d));
      default: return fallo('Acción desconocida');
    }
  } catch (e: any) {
    if (e && e.name === 'ConditionalCheckFailedException') fallo('Ese enlace ya lo usa otra tienda. Prueba con otro.');
    if (e && e.name === 'InvalidPasswordException') fallo('No se pudo crear la contraseña. Intenta de nuevo.');
    if (e && e.name === 'UsernameExistsException') fallo('Ese usuario ya existe. Prueba con otro.');
    throw e;
  }
};
