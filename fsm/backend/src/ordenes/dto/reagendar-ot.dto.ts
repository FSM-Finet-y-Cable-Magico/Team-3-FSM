import { IsDateString, IsIn, IsOptional, IsString, MaxLength } from 'class-validator';
import { MOTIVOS_REAGENDAR, type MotivoReagendar } from '../reagendar-ot.js';

/** SC-228: nueva fecha de la visita y por que se mueve. */
export class ReagendarOtDto {
  @IsDateString()
  fecha_programada: string;

  @IsIn(Object.keys(MOTIVOS_REAGENDAR))
  motivo: MotivoReagendar;

  /** Obligatorio con OTRO; el servicio rechaza uno que solo trae espacios. */
  @IsOptional()
  @IsString()
  @MaxLength(500)
  comentario?: string;
}
