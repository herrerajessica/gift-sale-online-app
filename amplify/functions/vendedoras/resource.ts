import { defineFunction, secret } from '@aws-amplify/backend';

// Cuentas creadas por la administración para vendedoras sin correo: usuario + contraseña.
export const vendedoras = defineFunction({
  name: 'vendedoras',
  // En el stack de datos: escribe la tienda y responde a AppSync (evita dependencias circulares).
  resourceGroupName: 'data',
  entry: './handler.ts',
  timeoutSeconds: 20,
  memoryMB: 256,
  environment: {
    // Código por correo para independizar una tienda hija.
    RESEND_API_KEY: secret('RESEND_API_KEY'),
    CORREO_REMITENTE: 'Showroomcito <pedidos@showroomcito.com>',
  },
});
