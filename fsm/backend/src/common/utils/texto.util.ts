import { Prisma } from '../../../generated/prisma/client.js';

/**
 * Busqueda de texto sin distinguir tildes ni mayusculas: "perez" encuentra a
 * "Pérez" y "munoz" a "Muñoz", y al reves.
 *
 * La base no tiene la extension unaccent y agregarla es tocar la BDD global,
 * que comparten los cuatro grupos. Por eso se normaliza en la consulta, con
 * funciones nativas de Postgres, y no el dato guardado: G2 y G8 leen y
 * escriben las mismas columnas.
 *
 * Las dos mitades (Postgres y JS) tienen que dejar el texto igual, o la
 * comparacion falla en silencio. Por eso comparten la tabla de letras y las
 * dos bajan a minusculas solo la A-Z: `lower()` de Postgres depende de la
 * collation de la base y `toLowerCase()` no.
 */
export const LETRAS_CON_TILDE =
  'ÁÀÄÂÃáàäâãÉÈËÊéèëêÍÌÏÎíìïîÓÒÖÔÕóòöôõÚÙÜÛúùüûÑñÇç';
export const LETRAS_SIN_TILDE =
  'AAAAAaaaaaEEEEeeeeIIIIiiiiOOOOOoooooUUUUuuuuNnCc';

const TABLA = new Map(
  [...LETRAS_CON_TILDE].map((letra, i) => [letra, LETRAS_SIN_TILDE[i]]),
);

/**
 * Lado JS. NFC primero: un texto que llega descompuesto ("e" + tilde suelta)
 * queda como una sola letra con tilde, que la tabla si reconoce.
 */
export function sinTildes(texto: string): string {
  return [...texto.normalize('NFC')]
    .map((letra) => TABLA.get(letra) ?? letra)
    .join('')
    .replace(/[A-Z]/g, (letra) => letra.toLowerCase());
}

/**
 * Lado Postgres, para una columna de texto. Quita tambien las tildes sueltas
 * (U+0300 a U+036F), por si alguna fila quedo guardada descompuesta.
 *
 * `columna` es SQL literal: pasar solo nombres de columna fijos, nunca texto
 * que venga del usuario.
 */
export function sqlSinTildes(columna: string): Prisma.Sql {
  return Prisma.sql`translate(
    translate(regexp_replace(${Prisma.raw(columna)}, '[\\u0300-\\u036f]', '', 'g'), ${LETRAS_CON_TILDE}, ${LETRAS_SIN_TILDE}),
    'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz'
  )`;
}
