import { test, expect } from '@playwright/test';
import { A, entrar, irPestana, enVistaPrevia } from './support/app';

// Tiendas hijas: una tienda con correo propio crea tiendas para vendedoras sin correo y puede independizarlas.
// En la página real no se crea ninguna tienda: el diálogo se cierra con Cancelar.

test.describe('REQ-047 Tiendas hijas', () => {
  test.skip(!enVistaPrevia && (!A.user || !A.pass), 'Define TEST_USER y TEST_PASSWORD');

  test('CP-127 La tienda madre crea una hija conectada como tienda de confianza y la independiza @REQ-047', async ({ page }) => {
    test.skip(!enVistaPrevia, 'Solo en la vista previa (crea una tienda)');
    await entrar(page, A.user, A.pass);
    await irPestana(page, /Mis tiendas hijas/);
    await page.locator('#crearHija').click();
    const dlg = page.getByRole('dialog', { name: 'Crear tienda hija' });
    await dlg.getByLabel('Nombre de la tienda').fill('Hija QA');
    await dlg.getByLabel('WhatsApp de la vendedora').fill('+51 912 345 678');
    await dlg.getByRole('button', { name: 'Crear cuenta y tienda' }).click();
    const listo = page.getByRole('dialog', { name: 'Datos para entrar' });
    await expect(listo).toContainText('compártele productos');
    await listo.getByRole('button', { name: 'Cerrar' }).click();
    const fila = page.locator('#hijasBox .hija', { hasText: 'Hija QA' });
    await expect(fila).toContainText('Usuario: hijaqa');
    // Queda como tienda de confianza de la madre
    expect(await page.evaluate("ST.confianza.some(r => r.estado === 'aceptada' && (r.tiendaA === 'hija-qa' || r.tiendaB === 'hija-qa'))")).toBe(true);
    // Independizar con el código que llega a su correo
    await fila.getByRole('button', { name: 'Independizar' }).click();
    const ind = page.getByRole('dialog', { name: 'Independizar tienda' });
    await page.locator('#indCorreo').fill('hija.qa@ejemplo.com');
    await ind.getByRole('button', { name: /Enviar código/ }).click();
    await page.locator('#indCodigo').fill('000000');
    await ind.getByRole('button', { name: 'Confirmar e independizar' }).click();
    await expect(ind).toContainText('El código no es correcto');
    await page.locator('#indCodigo').fill('123456');
    await ind.getByRole('button', { name: 'Confirmar e independizar' }).click();
    await expect(ind).toBeHidden();
    await expect(page.locator('#hijasBox .hija', { hasText: 'Hija QA' })).toHaveCount(0);
  });

  test('CP-128 La pestaña Mis tiendas hijas abre el formulario para crear una @REQ-047', async ({ page }) => {
    await entrar(page, A.user, A.pass);
    const tab = page.getByRole('tab', { name: /Mis tiendas hijas/ });
    test.skip(!(await tab.isVisible()), 'La cuenta de prueba es una tienda hija o no tiene correo propio');
    await tab.click();
    const crear = page.locator('#crearHija');
    await expect(crear).toBeVisible({ timeout: 20_000 });
    test.skip(await crear.isDisabled(), 'La cuenta de prueba llegó al límite de tiendas hijas');
    await crear.click();
    const dlg = page.getByRole('dialog', { name: 'Crear tienda hija' });
    for (const c of ['Nombre de la tienda', 'Enlace de la tienda', 'Usuario para entrar', 'WhatsApp de la vendedora']) await expect(dlg.getByLabel(c)).toBeVisible();
    await dlg.getByRole('button', { name: 'Cancelar' }).click();
    await expect(dlg).toBeHidden();
  });
});

test.describe('REQ-050 Una tienda hija desconectada se vuelve a conectar', () => {
  test('CP-132 Compartir productos en una hija desconectada la vuelve a conectar y la deja elegida @REQ-050', async ({ page }) => {
    test.skip(!enVistaPrevia, 'Solo en la vista previa (crea una tienda y corta su conexión)');
    await entrar(page, A.user, A.pass);
    await irPestana(page, /Mis tiendas hijas/);
    await page.locator('#crearHija').click();
    const dlg = page.getByRole('dialog', { name: 'Crear tienda hija' });
    await dlg.getByLabel('Nombre de la tienda').fill('Hija Desconectada');
    await dlg.getByRole('button', { name: 'Crear cuenta y tienda' }).click();
    await page.getByRole('dialog', { name: 'Datos para entrar' }).getByRole('button', { name: 'Cerrar' }).click();
    await page.evaluate("ST.confianza = ST.confianza.filter(r => r.tiendaA !== 'hija-desconectada' && r.tiendaB !== 'hija-desconectada'); guardar()");
    await irPestana(page, /Productos/);
    await irPestana(page, /Mis tiendas hijas/);
    const fila = page.locator('#hijasBox .hija', { hasText: 'Hija Desconectada' });
    await expect(fila).toContainText('No está conectada');
    await fila.getByRole('button', { name: 'Compartir productos' }).click();
    const sd = page.getByRole('dialog', { name: 'Compartir con tiendas de confianza' });
    const caja = sd.locator('.comp-quien label', { hasText: 'Hija Desconectada' }).locator('input');
    await expect(caja).toBeChecked();
  });
});
