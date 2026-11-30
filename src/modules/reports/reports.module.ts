import { Module } from '@nestjs/common';
import { ReportsController } from './reports.controller';
import { ReportsExportService } from './reports-export.service';
import { ReportsPluginService } from './reports-plugin.service';
import { ReportsService } from './reports.service';

@Module({
  controllers: [ReportsController],
  providers: [ReportsService, ReportsExportService, ReportsPluginService],
})
export class ReportsModule {}
