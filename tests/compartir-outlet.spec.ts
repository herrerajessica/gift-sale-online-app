import { test, expect } from '@playwright/test';
import { A, entrar, irPestana, enVistaPrevia, PREVIEW } from './support/app';

// Compartir con tiendas de confianza eligiendo qué y con quién; Outlet como atributo; tipo "Otro".
// En la página real ninguna prueba guarda cambios: los diálogos se cierran con Cancelar o Escape.

const sinCuenta = !enVistaPrevia && (!A.user || !A.pass);

test.describe('REQ-042 Compartir todos, por categoría o uno por uno, eligiendo a quién', () => {
  test.skip(sinCuenta, 'Define TEST_USER y TEST_PASSWORD');

  test('CP-119 El diálogo Compartir productos ofrece qué compartir y con quién @REQ-042', async ({ page }) => {
    await entrar(page, A.user, A.pass);
    await irPestana(page, /Tiendas de confianza/);
    const boton = page.locator('#confShare');
    test.skip(!(await boton.waitFor({ timeout: 15_000 }).then(() => true, () => false)), 'La cuenta de prueba no tiene tiendas de confianza');
    await boton.click();
    const dlg = page.getByRole('dialog', { name: 'Compartir con tiendas de confianza' });
    await expect(dlg).toBeVisible();
    test.skip(await dlg.getByText('Primero conecta una tienda').isVisible(), 'La cuenta de prueba no tiene tiendas de confianza');
    for (const t of ['Todos mis productos', 'Por categoría', 'Elegir uno por uno']) await expect(dlg.getByText(t)).toBeVisible();
    await expect(dlg.locator('.comp-quien input[type=checkbox]').first()).toBeChecked();
    await dlg.getByText('Por categoría').click();
    const compartir = dlg.locator('.send .btn.primary');
    await expect(compartir).toBeDisabled();                      // sin categoría elegida no hay nada que compartir
    await dlg.locator('.comp-cats .chip').first().click();
    await expect(compartir).toHaveText(/^Compartir \d+/);
    await dlg.locator('.comp-quien input[type=checkbox]').first().uncheck();
    if ((await dlg.locator('.comp-quien input[type=checkbox]').count()) === 1) await expect(compartir).toBeDisabled();
    await dlg.getByRole('button', { name: 'Cancelar' }).click();
    await expect(dlg).toBeHidden();
  });
});

test.describe('REQ-043 Outlet aparte de la categoría y tipo que no está en la lista', () => {
  test.skip(sinCuenta, 'Define TEST_USER y TEST_PASSWORD');

  test('CP-120 Al editar un producto se puede marcar Outlet y escribir otro tipo @REQ-043', async ({ page }) => {
    await entrar(page, A.user, A.pass);
    await page.locator('#grid .card button.open').first().click();
    await expect(page.locator('#eOutlet')).toBeVisible();
    await page.locator('#eTipo').selectOption('__otro__');
    await expect(page.locator('#eTipoOtro')).toBeVisible();
    await page.keyboard.press('Escape');                          // no se guarda nada
  });

  test('CP-121 La clienta filtra los productos Outlet con su propio botón @REQ-043', async ({ page }) => {
    test.skip(!enVistaPrevia, 'Solo en la vista previa (marca un producto como Outlet)');
    await page.goto(`${PREVIEW}#demo-vendedora`);
    await expect(page.locator('#grid .card').first()).toBeVisible();
    await page.evaluate(async () => { const w = window as any; const x = w.S.products.find((q: any) => !q.origenId && q.estado === 'disponible'); await w.S.db.doc('productos/' + x.id).update({ outlet: true }); });
    await page.goto(`${PREVIEW}#demo-cliente`);
    await page.waitForLoadState('load'); await page.waitForTimeout(800);
    const chip = page.locator('#cats .chip.outlet');
    await expect(chip).toBeVisible();
    await chip.click();
    await expect(page.locator('#grid .card')).toHaveCount(1);
    await expect(page.locator('#grid .card .outlet-tag')).toHaveText(/outlet/i);
  });
});

test.describe('REQ-048 Los productos de tiendas de confianza no cuentan para el plan', () => {
  test.skip(sinCuenta, 'Define TEST_USER y TEST_PASSWORD');

  test('CP-130 El plan cuenta solo los productos propios visibles @REQ-048', async ({ page }) => {
    await entrar(page, A.user, A.pass);
    await irPestana(page, /Plan y cobros/);
    const n = page.locator('#planBox .plan-n');
    await expect(n).toBeVisible();
    test.skip(/ilimitado/.test(await n.innerText()), 'La cuenta de prueba tiene un plan ilimitado');
    const propios = await page.evaluate("S.products.filter(p => p.estado !== 'oculto' && !p.origenId).length");
    await expect(n).toContainText(`${propios} de `);
  });
});

test.describe('REQ-049 Volver a agregar productos de una tienda de confianza después de borrarlos', () => {
  test('CP-131 Si borra un producto agregado de otra tienda, puede volver a agregarlo @REQ-049', async ({ page }) => {
    test.skip(!enVistaPrevia, 'Solo en la vista previa (agrega y borra productos)');
    await entrar(page, A.user, A.pass);
    const abrirRevender = async () => {
      await irPestana(page, /Tiendas de confianza/);
      await page.locator('#confBtn').click();
      const d = page.getByRole('dialog', { name: 'Tiendas de confianza' });
      await d.getByRole('button', { name: /^Para revender/ }).click();
      return d;
    };
    let dlg = await abrirRevender();
    const libres = dlg.locator('.rv-list input[type=checkbox]:not([disabled])');
    await expect(libres.first()).toBeVisible();
    const antes = await libres.count();
    await libres.first().check();
    await dlg.getByRole('button', { name: /^Agregar/ }).click();
    await expect.poll(() => page.evaluate('S.products.filter(x => x.origenId).length')).toBeGreaterThan(0);
    await dlg.getByRole('button', { name: 'Cerrar' }).first().click();
    await expect(dlg).toBeHidden();
    await page.evaluate("Promise.all(S.products.filter(x => x.origenId).map(x => S.db.doc('productos/' + x.id).delete()))");
    await expect.poll(() => page.evaluate('S.products.filter(x => x.origenId).length')).toBe(0);
    dlg = await abrirRevender();
    await expect(dlg.locator('.rv-list input[type=checkbox]:not([disabled])')).toHaveCount(antes);
  });
});

test.describe('REQ-052 Filtros en una sola fila', () => {
  test('CP-134 Las categorías van en una fila que se desliza y "Para:" agrupa Mujer, Hombre y Niños @REQ-052', async ({ page }) => {
    test.skip(!enVistaPrevia, 'Solo en la vista previa');
    await entrar(page, A.user, A.pass);
    const chips = page.locator('#cats .chip');
    await expect(chips.first()).toBeVisible();
    const tops = await chips.evaluateAll((xs) => [...new Set(xs.map((x) => Math.round(x.getBoundingClientRect().top)))]);
    expect(tops.length).toBe(1);
    await expect(page.locator('#pubs .pubs-lbl')).toHaveText(/Para:|For:/);
  });
});

test.describe('REQ-053 Al cambiar el precio, el precio para revendedoras se mueve igual', () => {
  test('CP-135 Si duplica el precio de un producto compartido, el precio para revendedoras también se duplica @REQ-053', async ({ page }) => {
    test.skip(!enVistaPrevia, 'Solo en la vista previa (cambia precios)');
    await page.setViewportSize({ width: 1280, height: 900 });
    await entrar(page, A.user, A.pass);
    await expect(page.locator('#grid .card').first()).toBeVisible();
    const id = await page.evaluate("(()=>{ const x=S.products.find(q=>!q.origenId && typeof q.precio==='number'); S.db.doc('productos/'+x.id).update({compartido:true, compartidoCon:[], precioReventa: Math.round(x.precio*0.8)}); return x.id; })()") as string;
    await expect.poll(() => page.evaluate(`S.products.find(q=>q.id==='${id}').precioReventa || 0`)).toBeGreaterThan(0);
    const antes = await page.evaluate(`(({precio,precioReventa})=>({precio,precioReventa}))(S.products.find(q=>q.id==='${id}'))`) as { precio: number; precioReventa: number };
    await page.locator(`#grid .card[data-id="${id}"]`).click();
    await page.locator('#ePrice').fill(String(antes.precio * 2));
    await page.getByRole('button', { name: 'Guardar' }).first().click();
    await expect.poll(() => page.evaluate(`S.products.find(q=>q.id==='${id}').precioReventa`)).toBe(antes.precioReventa * 2);
  });
});

test.describe('REQ-054 La búsqueda activa se ve y se quita con un toque', () => {
  test('CP-136 Con una búsqueda, las categorías cuentan solo lo que coincide y "Quitar la búsqueda" la limpia @REQ-054', async ({ page }) => {
    test.skip(!enVistaPrevia, 'Solo en la vista previa');
    await entrar(page, A.user, A.pass);
    await expect(page.locator('#grid .card').first()).toBeVisible();
    await page.locator('#q').fill('jean');
    await expect(page.locator('#count .filtro-activo')).toContainText('jean');
    await page.locator('#cats .cat-tile', { hasText: 'Zapatos' }).click();
    await expect(page.locator('#cats .cat-tile', { hasText: 'Zapatos' }).locator('.cn')).toHaveText(/0/);
    await page.locator('#emptyActs').getByRole('button', { name: /Quitar la búsqueda/ }).click();
    await expect(page.locator('#q')).toHaveValue('');
    await expect(page.locator('#grid .card').first()).toBeVisible();
  });
});
