import { test, expect } from '@playwright/test';
import { A, abrirPanelDuena, enVistaPrevia, PREVIEW } from './support/app';

// Cuentas asistidas: la administración crea la tienda de una vendedora sin correo (usuario + contraseña).
// En la página real no se crea ninguna cuenta: el diálogo se cierra con Cancelar.

test.describe('REQ-046 Cuentas para vendedoras sin correo', () => {
  test('CP-124 La administración crea la tienda y recibe usuario y contraseña para mandar por WhatsApp @REQ-046', async ({ page }) => {
    test.skip(!enVistaPrevia, 'Solo en la vista previa (crea una cuenta)');
    await abrirPanelDuena(page, A.user, A.pass);
    await page.locator('#crearVendedora').click();
    const dlg = page.getByRole('dialog', { name: 'Crear tienda para una vendedora' });
    await dlg.getByLabel('Nombre de la tienda').fill('Verduras Rosa QA');
    await expect(page.locator('#cvSlug')).toHaveValue('verduras-rosa-qa');
    await expect(page.locator('#cvUsuario')).toHaveValue('verdurasrosaqa');
    await dlg.getByLabel('WhatsApp de la vendedora').fill('+51 999 888 777');
    await dlg.getByRole('button', { name: 'Crear cuenta y tienda' }).click();
    const listo = page.getByRole('dialog', { name: 'Datos para entrar' });
    await expect(listo).toBeVisible();
    await expect(page.locator('#cvUsuarioListo')).toHaveText('verdurasrosaqa');
    await expect(page.locator('#cvClaveLista')).toHaveText(/^[A-Z][a-z]+-\d{4}-[a-z]+$/);
    await expect(listo.getByRole('link', { name: 'Enviar por WhatsApp' })).toHaveAttribute('href', /^https:\/\/wa\.me\/51999888777\?text=/);
    await listo.getByRole('button', { name: 'Cerrar' }).click();
    await page.locator('#panelFilter .chip', { hasText: 'Aprobadas' }).click();
    const fila = page.locator('#panelRows tr', { hasText: 'Verduras Rosa QA' });
    await expect(fila).toContainText('Usuario: verdurasrosaqa');
    await fila.getByRole('button', { name: 'Nueva contraseña' }).click();
    await expect(page.getByRole('dialog', { name: 'Datos para entrar' })).toBeVisible();
  });

  test('CP-129 Una tienda suelta sin correo se une como hija de la tienda de la administración @REQ-047', async ({ page }) => {
    test.skip(!enVistaPrevia, 'Solo en la vista previa (crea y une una tienda)');
    await abrirPanelDuena(page, A.user, A.pass);
    await page.locator('#crearVendedora').click();
    const dlg = page.getByRole('dialog', { name: 'Crear tienda para una vendedora' });
    await dlg.getByLabel('Nombre de la tienda').fill('Suelta QA');
    const comoHija = page.locator('#cvComoHija');
    test.skip(!(await comoHija.count()), 'La administración no tiene tienda propia en esta vista previa');
    await expect(comoHija).toBeChecked();                         // por defecto nace como hija
    await comoHija.uncheck();
    await dlg.getByRole('button', { name: 'Crear cuenta y tienda' }).click();
    await page.getByRole('dialog', { name: 'Datos para entrar' }).getByRole('button', { name: 'Cerrar' }).click();
    await page.locator('#panelFilter .chip', { hasText: 'Aprobadas' }).click();
    const fila = page.locator('#panelRows tr', { hasText: 'Suelta QA' });
    const unir = fila.getByRole('button', { name: /^Hacer hija de/ });
    test.skip(!(await unir.count()), 'La administración no tiene tienda propia en esta vista previa');
    await unir.click();
    await expect(fila).toContainText('Hija de');
    await expect(unir).toHaveCount(0);
  });

  test('CP-125 El panel de la dueña tiene el botón para crear tiendas de vendedoras @REQ-046', async ({ page }) => {
    test.skip(!enVistaPrevia && (!A.user || !A.pass), 'Define TEST_USER y TEST_PASSWORD (cuenta SUPERADMIN)');
    await abrirPanelDuena(page, A.user, A.pass);
    await page.locator('#crearVendedora').click();
    const dlg = page.getByRole('dialog', { name: 'Crear tienda para una vendedora' });
    for (const c of ['Nombre de la tienda', 'Enlace de la tienda', 'Usuario para entrar', 'WhatsApp de la vendedora']) await expect(dlg.getByLabel(c)).toBeVisible();
    await dlg.getByRole('button', { name: 'Cancelar' }).click();
    await expect(dlg).toBeHidden();
  });

  test('CP-126 Para entrar se puede escribir el usuario en lugar del correo @REQ-046', async ({ page }) => {
    await page.goto(enVistaPrevia ? `${PREVIEW}#demo-inicio` : '/');
    if (enVistaPrevia) { await page.waitForLoadState('load'); await page.waitForTimeout(800); }
    await page.evaluate(() => { location.hash = 'entrar'; });
    await page.reload();
    const campo = page.locator('#loginEmail');
    await expect(campo).toBeVisible({ timeout: 15_000 });
    await expect(page.locator('#emailRow')).toContainText(/Correo o usuario|Email or username/);
    await expect(campo).toHaveAttribute('type', 'text');
  });
});
