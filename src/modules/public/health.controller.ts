import { Controller, Get } from '@nestjs/common';
import { Public } from '../../common/decorators/public.decorator';

/**
 * Prova de vida para a hospedagem (health check do Render/Koyeb e o `HEALTHCHECK` do Docker). Só diz que o
 * processo responde: de propósito não consulta o banco, para uma queda momentânea dele não reiniciar a API.
 */
@Public()
@Controller('health')
export class HealthController {
  @Get()
  check(): { status: 'ok' } {
    return { status: 'ok' };
  }
}
