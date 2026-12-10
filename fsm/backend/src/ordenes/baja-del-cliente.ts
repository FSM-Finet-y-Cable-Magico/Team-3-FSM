import { ConflictException } from '@nestjs/common';
import type { PrismaService } from '../prisma/prisma.service.js';
import { ESTADO_PUERTO } from '../planta-externa/dto/editar-topologia.dto.js';
import { TIPO_OT_BAJA } from './fan-out/momento-fan-out.js';

/**
 * Reglas de una OT de BAJA que valen venga de donde venga: la que pide el CRM
 * por `/integraciones/ordenes-baja` y la que crea el jefe tecnico al derivar un
 * ticket de termino de servicio. Si cada camino tuviera las suyas, una baja
 * liberaria el puerto y la otra no.
 */

/** Una OT de baja sigue viva mientras no se complete ni se cancele. */
export const ESTADOS_BAJA_ACTIVA = [
  'PENDIENTE',
  'ASIGNADA',
  'EN_CURSO',
  'PENDIENTE_CLIENTE_AUSENTE',
  'PENDIENTE_APROBACION',
];

type Prisma = Pick<PrismaService, 'orden_trabajo' | 'puerto_nap' | 'registro_ont'>;

/**
 * Una sola baja en curso por cliente. Con dos, el tecnico iria dos veces a
 * retirar lo mismo y el CRM recibiria dos avisos de baja del mismo servicio.
 */
export async function rechazarSiHayBajaActiva(
  prisma: Prisma,
  id_cliente: number,
  id_empresa: number,
): Promise<void> {
  const activa = await prisma.orden_trabajo.findFirst({
    where: { id_empresa, id_cliente, tipo_ot: TIPO_OT_BAJA, estado: { in: ESTADOS_BAJA_ACTIVA } },
    select: { id_ot: true, estado: true },
  });
  if (activa) {
    throw new ConflictException({
      codigo: 'OT_BAJA_ACTIVA',
      message: `El cliente ya tiene la OT de baja ${activa.id_ot} en ${activa.estado}`,
      id_ot: activa.id_ot,
      estado: activa.estado,
    });
  }
}

/**
 * La caja del cliente. Primero la de su puerto OCUPADO: es la que
 * `moverPuerto('desconectar')` libera al aprobar el retiro, y si SmartOLT dice
 * otra caja, usar esa dejaria el puerto ocupado. Si no tiene puerto, la que
 * mas se repite entre sus ONT. Null si no se sabe; la OT sale igual.
 */
export async function cajaDelCliente(prisma: Prisma, id_cliente: number, id_empresa: number): Promise<number | null> {
  const puerto = await prisma.puerto_nap.findFirst({
    where: { id_cliente_asociado: id_cliente, estado: ESTADO_PUERTO.OCUPADO, id_caja_nap: { not: null } },
    orderBy: { id_puerto: 'asc' },
    select: { id_caja_nap: true },
  });
  if (puerto?.id_caja_nap != null) return puerto.id_caja_nap;
  const onts = await prisma.registro_ont.findMany({
    where: { id_cliente, id_empresa, id_caja_nap: { not: null } },
    select: { id_caja_nap: true },
  });
  if (onts.length === 0) return null;
  const veces = new Map<number, number>();
  for (const o of onts) veces.set(o.id_caja_nap!, (veces.get(o.id_caja_nap!) ?? 0) + 1);
  return [...veces].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0];
}
