import { Injectable, NotFoundException } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { GameAccessService } from '../../common/access/game-access.service';
import type { RequestUser } from '../../common/interfaces/jwt-payload.interface';
import type { GameAchievementConfig } from '../../contracts';
import { PrismaService } from '../../prisma/prisma.service';
import type { GameAchievementDto, UpdateGameAchievementDto } from './dto/game-achievement.dto';
import { GamesService } from './games.service';

/** Conquistas do jogo (aba "Conquistas" do estúdio): as do jogo se editam; as globais (`gameId` nulo) só aparecem. */
@Injectable()
export class GameAchievementsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: GameAccessService,
    private readonly games: GamesService,
  ) {}

  async list(user: RequestUser, gameId: string): Promise<GameAchievementConfig[]> {
    await this.games.findOne(user, gameId);
    const conquistas = await this.prisma.gameAchievement.findMany({
      where: { OR: [{ gameId }, { gameId: null }] },
      include: { _count: { select: { players: { where: { gameId } } } } },
      orderBy: { position: 'asc' },
    });
    return conquistas.map(toAchievementConfig);
  }

  async create(user: RequestUser, gameId: string, dto: GameAchievementDto): Promise<GameAchievementConfig> {
    await this.access.assert(user, gameId, 'EDIT_INFO');
    const ultima = await this.prisma.gameAchievement.aggregate({ where: { gameId }, _max: { position: true } });
    const criada = await this.prisma.gameAchievement.create({
      data: {
        gameId,
        title: dto.title.trim(),
        description: dto.description.trim(),
        icon: dto.icon ?? 'conquista-padrao',
        rule: dto.rule ?? null,
        position: dto.position ?? (ultima._max.position ?? -1) + 1,
      },
      include: { _count: { select: { players: { where: { gameId } } } } },
    });
    return toAchievementConfig(criada);
  }

  async update(user: RequestUser, gameId: string, achievementId: string, dto: UpdateGameAchievementDto): Promise<GameAchievementConfig> {
    await this.access.assert(user, gameId, 'EDIT_INFO');
    await this.achievementOf(gameId, achievementId);
    const atualizada = await this.prisma.gameAchievement.update({
      where: { id: achievementId },
      data: { title: dto.title?.trim(), description: dto.description?.trim(), icon: dto.icon, rule: dto.rule, position: dto.position },
      include: { _count: { select: { players: { where: { gameId } } } } },
    });
    return toAchievementConfig(atualizada);
  }

  async remove(user: RequestUser, gameId: string, achievementId: string): Promise<{ deleted: true }> {
    await this.access.assert(user, gameId, 'EDIT_INFO');
    await this.achievementOf(gameId, achievementId);
    await this.prisma.$transaction([
      this.prisma.playerGameAchievement.deleteMany({ where: { gameAchievementId: achievementId } }),
      this.prisma.gameAchievement.delete({ where: { id: achievementId } }),
    ]);
    return { deleted: true };
  }

  /** As conquistas que valem para todos os jogos (`gameId` nulo) não se editam pelo jogo. */
  private async achievementOf(gameId: string, achievementId: string) {
    const conquista = await this.prisma.gameAchievement.findFirst({ where: { id: achievementId, gameId } });
    if (!conquista) throw new NotFoundException({ message: 'Conquista não encontrada neste jogo.' });
    return conquista;
  }
}

function toAchievementConfig(
  c: Prisma.GameAchievementGetPayload<{ include: { _count: { select: { players: true } } } }>,
): GameAchievementConfig {
  return {
    id: c.id,
    gameId: c.gameId,
    title: c.title,
    description: c.description,
    icon: c.icon,
    rule: c.rule,
    position: c.position,
    unlockedCount: c._count.players,
  };
}
