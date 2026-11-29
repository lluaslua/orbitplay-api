import { Module } from '@nestjs/common';
import { PlayerModule } from '../player/player.module';
import { CommunityAccessGuard } from './community-access.guard';
import { CommunityTicketService } from './community-ticket.service';
import { CommunityController } from './community.controller';
import { CommunityHub } from './community.hub';
import { CommunitySocketServer } from './community-socket.server';
import { CommunityService } from './community.service';

@Module({
  imports: [PlayerModule],
  controllers: [CommunityController],
  providers: [CommunityService, CommunityAccessGuard, CommunityHub, CommunitySocketServer, CommunityTicketService],
})
export class CommunityModule {}
