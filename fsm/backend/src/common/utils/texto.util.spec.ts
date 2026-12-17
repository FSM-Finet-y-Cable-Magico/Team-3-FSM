import { describe, expect, it } from '@jest/globals';
import {
  LETRAS_CON_TILDE,
  LETRAS_SIN_TILDE,
  sinTildes,
  sqlSinTildes,
} from './texto.util.js';

describe('sinTildes', () => {
  it('quita tildes, la ñ y las mayusculas', () => {
    expect(sinTildes('José Pérez MUÑOZ')).toBe('jose perez munoz');
    expect(sinTildes('Güemes Ávila')).toBe('guemes avila');
  });

  it('reconoce una tilde que llega descompuesta', () => {
    expect(sinTildes('Pe\u0301rez')).toBe('perez');
  });

  it('las dos tablas calzan letra por letra', () => {
    // Si se descuadran, translate() de Postgres corre o borra letras.
    expect([...LETRAS_CON_TILDE]).toHaveLength([...LETRAS_SIN_TILDE].length);
  });

  it('la columna va literal y las letras como parametros', () => {
    const sql = sqlSinTildes('nombre_completo');
    expect(sql.sql).toContain('regexp_replace(nombre_completo');
    expect(sql.values).toEqual([LETRAS_CON_TILDE, LETRAS_SIN_TILDE]);
  });
});
