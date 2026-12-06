import { test, expect, Page } from '@playwright/test';
import { A, entrar, enVistaPrevia } from './support/app';

// Disponibilidad al día y subir con Excel. Ninguna prueba deja cambios en la tienda:
// el pedido de WhatsApp se cierra como "No se vendió nada", "Vendí 1" se deshace,
// la orden "vendí 1" se descarta y el Excel no se publica.

const sinVistaPrevia = !enVistaPrevia && (!A.user || !A.pass);

async function decir(page: Page, texto: string) {
  if (!(await page.locator('#asis').isVisible())) await page.locator('#asisBtn').click();
  await page.locator('#asisInput').fill(texto);
  await page.keyboard.press('Enter');
  return page.locator('.burbuja.assistant').last();
}

test.describe('REQ-038 Disponibilidad al día', () => {
  test.skip(sinVistaPrevia, 'Define TEST_USER y TEST_PASSWORD');

  test('CP-113 El pedido por WhatsApp se anota y se confirma desde el enlace del mensaje @REQ-038', async ({ page, browser }) => {
    test.skip(enVistaPrevia, 'Necesita la página real (el enlace ?venta= y otra ventana sin sesión)');
    await entrar(page, A.user, A.pass);
    const enlaceTienda = await page.locator('#viewStore').getAttribute('href');
    test.skip(!enlaceTienda, 'La cuenta de prueba no tiene tienda');

    // La clienta, en otra ventana sin sesión, arma el pedido y lo envía por WhatsApp.
    const cliente = await browser.newContext();
    let waUrl = '';
    await cliente.route('https://wa.me/**', (r) => { waUrl = r.request().url(); return r.fulfill({ status: 200, body: 'ok' }); });
    await cliente.route('https://api.whatsapp.com/**', (r) => r.fulfill({ status: 200, body: 'ok' }));
    const tienda = await cliente.newPage();
    await tienda.goto(new URL(enlaceTienda!, page.url()).toString());
    const card = tienda.locator('#grid .card').filter({ has: tienda.getByRole('button', { name: /^\+ (Agregar|Add)/ }) }).first();
    test.skip(!(await card.waitFor({ timeout: 20_000 }).then(() => true, () => false)), 'La tienda de prueba no tiene productos disponibles');
    await card.getByRole('button', { name: /^\+ (Agregar|Add)/ }).click();
    await tienda.locator('#cartbar').click();
    const dialogo = tienda.getByRole('dialog', { name: /Mi pedido|My order/ });
    const enviar = dialogo.getByRole('link', { name: /Enviar pedido por WhatsApp|Send order on WhatsApp/ });
    test.skip(!(await enviar.isVisible()), 'La tienda de prueba no tiene número de WhatsApp');
    await enviar.click();
    await expect.poll(() => waUrl, { timeout: 15_000 }).toContain('wa.me');
    const texto = decodeURIComponent(waUrl);
    const venta = (texto.match(/[?&]venta=([0-9a-f-]{36})/) || [])[1];
    await cliente.close();
    test.skip(!venta, 'El pedido no se pudo anotar (¿la tienda de prueba está aprobada?)');
    expect(texto).toMatch(/confirmar venta|confirm sale/);

    // La vendedora abre el enlace del mensaje y ve el pedido para confirmar.
    await page.goto(`/?venta=${venta}`);
    const confirmar = page.getByRole('dialog', { name: 'Confirmar venta' });
    await expect(confirmar).toBeVisible({ timeout: 30_000 });
    await expect(confirmar.locator('.venta-fila')).toHaveCount(1);
    await expect(confirmar.getByRole('button', { name: /Confirmar lo vendido/ })).toBeEnabled();
    // Bajar a 0 desactiva "Confirmar lo vendido"
    await confirmar.getByRole('button', { name: /^Una menos de/ }).click();
    await expect(confirmar.getByRole('button', { name: /Confirmar lo vendido/ })).toBeDisabled();
    // Se cierra sin tocar el stock
    await confirmar.getByRole('button', { name: 'No se vendió nada' }).click();
    await expect(page.locator('#toast')).toContainText('no se descontó nada');
  });

  test('CP-114 "Vendí 1" descuenta una unidad y "Deshacer" la devuelve @REQ-038', async ({ page }) => {
    await entrar(page, A.user, A.pass);
    const candidata = page.locator('#grid .card').filter({ has: page.locator('.btn.vendi') }).filter({ has: page.locator('.cod-tag') })
      .filter({ has: page.locator('.stockpill', { hasText: /\d+ en stock/ }) }).first();
    test.skip(!(await candidata.waitFor({ timeout: 20_000 }).then(() => true, () => false)), 'No hay productos con cantidad para probar');
    // Se sigue la tarjeta por su código: al tocar "Vendí 1" el botón cambia por "Deshacer".
    const cod = await candidata.locator('.cod-tag').innerText();
    const card = page.locator('#grid .card').filter({ has: page.locator('.cod-tag', { hasText: cod }) });
    const antes = Number((await card.locator('.stockpill').innerText()).match(/\d+/)![0]);
    await card.locator('.btn.vendi').click();
    await expect(card.locator('.vendi-deshacer')).toBeVisible();
    if (antes > 1) await expect(card.locator('.stockpill')).toContainText(`${antes - 1} en stock`);
    await card.locator('.vendi-deshacer').click();
    await expect(card.locator('.stockpill')).toContainText(`${antes} en stock`);
  });

  test('CP-115 La orden rápida "<código> vendí 1" propone descontar una unidad @REQ-038', async ({ page }) => {
    await entrar(page, A.user, A.pass);
    const card = page.locator('#grid .card').filter({ has: page.locator('.btn.vendi') }).filter({ has: page.locator('.cod-tag') }).first();
    test.skip(!(await card.waitFor({ timeout: 20_000 }).then(() => true, () => false)), 'No hay productos disponibles con código');
    const cod = await card.locator('.cod-tag').innerText();
    const resp = await decir(page, `${cod} vendí 1`);
    await expect(resp).toContainText('vender 1');
    const tarjeta = page.locator('.propuesta').last();
    await tarjeta.getByRole('button', { name: 'Descartar' }).click();
    await expect(tarjeta).toContainText('Descartado');
  });
});

test.describe('REQ-039 Subir productos con Excel', () => {
  test.skip(sinVistaPrevia || enVistaPrevia, 'Define TEST_USER y TEST_PASSWORD (necesita la página real)');

  test('CP-116 Se descarga la plantilla y un archivo con productos pasa a "Revisa tus productos" @REQ-039', async ({ page }) => {
    await entrar(page, A.user, A.pass);
    await page.locator('#formaExcel').click();
    const dialogo = page.getByRole('dialog', { name: 'Subir con Excel' });
    await expect(dialogo).toBeVisible();
    const plantilla = await dialogo.getByRole('link', { name: /Descargar plantilla/ }).getAttribute('href');
    const r = await page.request.get(new URL(plantilla!, page.url()).toString());
    expect(r.status()).toBe(200);
    expect((await r.body()).subarray(0, 2).toString()).toBe('PK');   // un .xlsx es un zip
    const csv = 'Nombre,Marca,Precio,Cantidad,Condición\nCartera de prueba QA,Guess,99,2,Nuevo con etiqueta\n,,abc,,\n';
    await dialogo.locator('input[type=file]').setInputFiles({ name: 'productos.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
    const revisar = page.getByRole('dialog', { name: 'Revisa tus productos' });
    await expect(revisar).toBeVisible({ timeout: 30_000 });
    await expect(revisar).toContainText('1 producto de tu Excel');
    await expect(revisar.locator('input').first()).toHaveValue('Cartera de prueba QA');
    await revisar.getByRole('button', { name: 'Cerrar' }).click();
    await expect(revisar).toBeHidden();
  });
});

test.describe('REQ-051 Sumar a la venta lo que la clienta pidió por el chat', () => {
  test('CP-133 Al escribir un código sin guion aparece el producto con foto y se suma con un toque @REQ-051', async ({ page }) => {
    test.skip(!enVistaPrevia, 'Solo en la vista previa (crea un pedido de WhatsApp de prueba)');
    await entrar(page, A.user, A.pass);
    await page.evaluate("ST.pedidos['maria-importados'].push({id:'cp133-demo',tiendaId:'maria-importados',items:JSON.stringify([{id:'p2',nombre:'Zapatillas',q:1}]),total:0,moneda:'pen',cliente:'Prueba',nota:'',metodo:'whatsapp',estado:'por_confirmar',createdAt:new Date().toISOString()}); guardar()");
    await page.reload();
    await expect(page.locator('#grid .card').first()).toBeVisible({ timeout: 20_000 });
    await page.getByRole('tab', { name: /Pedidos/ }).click();
    await page.getByRole('button', { name: 'Confirmar venta' }).first().click();
    const d = page.getByRole('dialog', { name: 'Confirmar venta' });
    await d.getByRole('searchbox').pressSequentially('rop003');
    await expect(d.locator('.venta-sug')).toHaveCount(1);
    await d.locator('.venta-sug').click();
    await expect(d.locator('.venta-fila')).toHaveCount(2);
    await d.getByRole('searchbox').pressSequentially('zzzz');
    await expect(d.locator('.venta-sugerencias')).toContainText('No hay productos con eso');
  });
});
