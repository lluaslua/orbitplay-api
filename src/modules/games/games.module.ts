import { Module } from '@nestjs/common';
import { MulterModule } from '@nestjs/platform-express';
import { StorageService } from '../../common/storage/storage.service';
import { GameAchievementsService } from './game-achievements.service';
import { GameReviewsService } from './game-reviews.service';
import { GameStatsService } from './game-stats.service';
import { GamesController } from './games.controller';
import { GamesService } from './games.service';

@Module({
  imports: [
    // O upload cai na pasta temporária e só vai para o lugar certo depois de validado.
    MulterModule.registerAsync({
      inject: [StorageService],
      useFactory: (storage: StorageService) => ({ dest: storage.tmpDir }),
    }),
  ],
  controllers: [GamesController],
  providers: [GamesService, GameStatsService, GameAchievementsService, GameReviewsService],
  exports: [GamesService],
})
export class GamesModule {}
