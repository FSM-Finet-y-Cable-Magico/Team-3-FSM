import { describe, expect, it } from '@jest/globals';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { EscalarTicketDto } from './dto/tickets.dto.js';

/**
 * Un ticket de termino de servicio se deriva a una OT de BAJA: el tecnico va a
 * retirar los equipos, el jefe tecnico aprueba y el CRM da la baja oficial al
 * recibir el aviso del cierre. La instalacion sigue fuera: no nace de un ticket.
 */
const errores = async (tipo_ot: string) =>
  validate(plainToInstance(EscalarTicketDto, { tipo_ot }));

describe('tipos de OT al derivar un ticket', () => {
  it('acepta BAJA', async () => {
    expect(await errores('BAJA')).toHaveLength(0);
  });

  it('sigue rechazando INSTALACION', async () => {
    expect(await errores('INSTALACION')).not.toHaveLength(0);
  });
});
