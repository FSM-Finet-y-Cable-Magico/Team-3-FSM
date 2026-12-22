/**
 * SC-255: las OT que un tecnico tiene a su cargo y quedarian sin nadie si su
 * cuenta se desactiva. Son las que su vista de terreno muestra como activas.
 *
 * Cliente ausente cuenta: al reagendarla vuelve a ASIGNADA con el MISMO
 * tecnico. PENDIENTE no, aunque conserve el `id_tecnico`: el jefe tecnico la
 * vuelve a asignar. Tampoco PENDIENTE_APROBACION: el trabajo ya se hizo.
 */
export const ESTADOS_OT_ACTIVAS = ['ASIGNADA', 'EN_CURSO', 'PENDIENTE_CLIENTE_AUSENTE'] as const;
