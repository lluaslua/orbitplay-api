import { IsEmail } from 'class-validator';

export class ResendCodeDto {
  @IsEmail({}, { message: 'Informe um e-mail válido.' })
  email: string;
}
