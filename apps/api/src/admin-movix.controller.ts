import { Controller, UseGuards } from '@nestjs/common';
import { AdminSpeedTestController } from './admin-speed-test.controller';
import { AdminTokenGuard } from './admin-token.guard';
import { PrismaService } from './prisma.service';
import { PublicationWorkflowService } from './publication-workflow.service';
import { MOVIX_PAGE_SLUG, MOVIX_PAGE_TYPE } from './movix-page-model';
import { validateMovixPage } from './movix-page';

@Controller('admin/sites/:siteId/movix')
@UseGuards(AdminTokenGuard)
export class AdminMovixController extends AdminSpeedTestController {
  protected override readonly page = { type: MOVIX_PAGE_TYPE, slug: MOVIX_PAGE_SLUG, editor: 'movix', validate: validateMovixPage } as const;

  constructor(prisma: PrismaService, publications: PublicationWorkflowService) {
    super(prisma, publications);
  }
}
