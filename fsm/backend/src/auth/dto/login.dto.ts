import { IsString, IsNotEmpty } from 'class-validator';

export class LoginDto {
  /**
   * El correo o el nombre de usuario (SC-255). El campo conserva su nombre
   * porque Inventario usa el mismo, y asi no se rompe a quien ya llama a este
   * endpoint.
   */
  @IsString()
  @IsNotEmpty()
  nombre_usuario: string;

  @IsString()
  @IsNotEmpty()
  password: string;
}
