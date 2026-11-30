import { Global, Module } from '@nestjs/common';
import { AnswerFilesService } from './answer-files.service';
import { StorageService } from './storage.service';

@Global()
@Module({
  providers: [StorageService, AnswerFilesService],
  exports: [StorageService, AnswerFilesService],
})
export class StorageModule {}
