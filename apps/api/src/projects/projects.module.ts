import { Module } from '@nestjs/common';
import { ProjectDraftsController, ProjectsController } from './projects.controller.js';
import { ProjectsService } from './projects.service.js';

@Module({
  controllers: [ProjectsController, ProjectDraftsController],
  providers: [ProjectsService],
})
export class ProjectsModule {}
