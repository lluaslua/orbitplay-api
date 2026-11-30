import { Module } from '@nestjs/common';
import { AnalysisModule } from '../analysis/analysis.module';
import { UsersModule } from '../users/users.module';
import { ParticipationService } from './participation.service';
import { RewardService } from './reward.service';
import { PlayerController } from './player.controller';
import { PlayerGameService } from './player-game.service';
import { PlayerRankingService } from './player-ranking.service';
import { PlayerSessionReviewService } from './player-session-review.service';
import { PlayerService } from './player.service';

@Module({
  imports: [AnalysisModule, UsersModule],
  controllers: [PlayerController],
  providers: [PlayerService, PlayerRankingService, PlayerGameService, PlayerSessionReviewService, ParticipationService, RewardService],
  // A comunidade pergunta se o tester já jogou o jogo.
  exports: [PlayerService],
})
export class PlayerModule {}
