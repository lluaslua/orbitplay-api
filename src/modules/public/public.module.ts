import { Module } from '@nestjs/common';
import { GamesModule } from '../games/games.module';
import { HealthController } from './health.controller';
import { OpenAppController } from './open-app.controller';
import { ContentController, PublicController } from './public.controller';

@Module({
  imports: [GamesModule],
  controllers: [PublicController, ContentController, HealthController, OpenAppController],
})
export class PublicModule {}
